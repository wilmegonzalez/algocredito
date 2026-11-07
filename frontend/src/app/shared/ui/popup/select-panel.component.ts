import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  ViewChild,
  afterNextRender,
  computed,
  inject,
  Injector,
  signal
} from '@angular/core';
import {
  SEARCH_THRESHOLD,
  SelectPanelOption,
  filterOptions,
  nextEnabled,
  normalizeSearch
} from './native-control.logic';

let nextPanelId = 0;

/** Lista de opciones de un `<select>`, pintada por la aplicación en todos los sistemas. */
@Component({
  selector: 'app-select-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (searchable()) {
      <div class="search">
        <input #search type="text" role="combobox" autocomplete="off" spellcheck="false"
          placeholder="Buscar…" data-native-picker
          aria-expanded="true" aria-autocomplete="list"
          [attr.aria-label]="'Buscar en ' + name()"
          [attr.aria-controls]="listId"
          [attr.aria-activedescendant]="activeId()"
          [value]="query()" (input)="onQuery($event)" />
      </div>
    }
    <ul #list class="list" role="listbox" [id]="listId"
      [attr.tabindex]="searchable() ? -1 : 0"
      [attr.aria-label]="name()"
      [attr.aria-activedescendant]="searchable() ? null : activeId()"
      (mousedown)="$event.preventDefault()">
      @for (option of visible(); track option.index; let i = $index) {
        @if (option.group && option.group !== visible()[i - 1]?.group) {
          <li class="group" role="presentation">{{ option.group }}</li>
        }
        <li role="option" class="option" [id]="optionId(i)"
          [class.active]="i === active()"
          [class.selected]="option.index === selectedIndex()"
          [class.indented]="option.group"
          [attr.aria-selected]="option.index === selectedIndex()"
          [attr.aria-disabled]="option.disabled ? 'true' : null"
          (mousemove)="hover(i)" (click)="choose(option)">
          <span class="label">{{ option.label || '—' }}</span>
          @if (option.index === selectedIndex()) {
            <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14"><path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          }
        </li>
      }
      @if (!visible().length) {
        <li class="empty" role="presentation">Sin resultados</li>
      }
    </ul>
    @if (searchable()) {
      <span class="status" role="status">{{ visible().length }} {{ visible().length === 1 ? 'resultado' : 'resultados' }}</span>
    }
  `,
  styles: [`
    :host {
      box-sizing: border-box; display: flex; flex-direction: column; width: 100%; min-width: 0;
      max-height: var(--ui-popup-max-height, 320px); overflow: hidden;
      background: var(--bg-neutral-surface); color: var(--text);
      border: 1px solid var(--border-neutral-border); border-radius: var(--ui-radius-control, 10px);
      box-shadow: 0 12px 30px rgba(12, 26, 19, .18); font-size: .875rem;
    }
    .search { flex: 0 0 auto; padding: 8px; border-bottom: 1px solid var(--border-neutral-soft, var(--border-neutral-border)); }
    .search input {
      box-sizing: border-box; width: 100%; min-height: 38px; padding: 7px 10px; font: inherit;
      color: var(--text); background: var(--bg-neutral-surface);
      border: 1px solid var(--border-neutral-border); border-radius: 8px;
    }
    .search input:focus-visible { outline: 2px solid var(--text-accent-strong); outline-offset: 1px; }
    .list { flex: 1 1 auto; min-height: 0; margin: 0; padding: 4px; list-style: none; overflow-y: auto; overscroll-behavior: contain; }
    .list:focus-visible { outline: 2px solid var(--text-accent-strong); outline-offset: -2px; border-radius: inherit; }
    .option {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      min-height: var(--ui-hit-target, 36px); padding: 7px 10px; border-radius: 7px; cursor: pointer;
      line-height: 1.35;
    }
    .label { min-width: 0; overflow-wrap: break-word; }
    .option svg { flex: 0 0 auto; color: var(--text-accent-strong); }
    .option.indented { padding-inline-start: 20px; }
    .option.active { background: var(--bg-accent-subtle); box-shadow: inset 0 0 0 1px var(--border-accent-strong); }
    .option.selected { font-weight: 700; color: var(--text-accent-strong); }
    .option[aria-disabled='true'] { color: var(--text-neutral-muted); cursor: not-allowed; background: none; box-shadow: none; }
    .group { padding: 8px 10px 4px; color: var(--text-neutral-muted); font-size: .75rem; font-weight: 700; }
    .empty { padding: 14px 10px; color: var(--text-neutral-muted); text-align: center; }
    .status { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    @media (forced-colors: active) {
      :host { border-color: CanvasText; }
      .option.active { outline: 2px solid Highlight; outline-offset: -2px; box-shadow: none; }
    }
    @media (max-width: 700px), (pointer: coarse) {
      .search input { font-size: 16px; min-height: 44px; }
      .option { min-height: 44px; }
    }
  `]
})
export class SelectPanelComponent {
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly panelId = ++nextPanelId;
  private typeahead = '';
  private typeaheadTimer: ReturnType<typeof setTimeout> | null = null;

  @ViewChild('search') private search?: ElementRef<HTMLInputElement>;
  @ViewChild('list') private list?: ElementRef<HTMLElement>;

  readonly listId = `ui-select-list-${this.panelId}`;
  readonly name = signal('Seleccionar');
  readonly options = signal<readonly SelectPanelOption[]>([]);
  readonly selectedIndex = signal(-1);
  readonly query = signal('');
  readonly active = signal(0);
  readonly searchable = computed(() => this.options().length > SEARCH_THRESHOLD);
  readonly visible = computed(() => filterOptions(this.options(), this.query()));
  readonly activeId = computed(() => (this.visible().length ? this.optionId(this.active()) : null));

  /** Lo fija el servicio que abre el panel. */
  onChoose: (index: number) => void = () => undefined;
  onClose: (restoreFocus: boolean) => void = () => undefined;

  configure(name: string, options: readonly SelectPanelOption[], selectedIndex: number): void {
    this.name.set(name);
    this.options.set(options);
    this.selectedIndex.set(selectedIndex);
    this.resetActive();
    afterNextRender(() => {
      (this.search?.nativeElement ?? this.list?.nativeElement)?.focus({ preventScroll: true });
      this.scrollActiveIntoView();
    }, { injector: this.injector });
  }

  /** Opciones que llegan o cambian con el menú abierto (consultas asíncronas). */
  refresh(options: readonly SelectPanelOption[], selectedIndex: number): void {
    this.options.set(options);
    this.selectedIndex.set(selectedIndex);
    this.active.update((value) => Math.min(value, Math.max(0, this.visible().length - 1)));
  }

  optionId(position: number): string {
    return `ui-select-${this.panelId}-${position}`;
  }

  hover(position: number): void {
    if (!this.visible()[position]?.disabled) this.active.set(position);
  }

  choose(option: SelectPanelOption): void {
    if (!option.disabled) this.onChoose(option.index);
  }

  onQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
    this.resetActive();
    this.afterRenderScroll();
  }

  /*
   * El panel puede vivir dentro de un formulario o un modal: sus teclas, clics y
   * el texto de búsqueda no deben llegar a sus manejadores (marcar el formulario
   * como modificado, cerrar el modal, cerrar un filtro por «clic fuera»).
   */
  @HostListener('input', ['$event'])
  @HostListener('change', ['$event'])
  @HostListener('click', ['$event'])
  @HostListener('mousedown', ['$event'])
  @HostListener('touchend', ['$event'])
  isolate(event: Event): void {
    event.stopPropagation();
  }

  @HostListener('keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    // Tab sigue su camino: el foco vuelve al select y el navegador pasa al siguiente.
    if (event.key === 'Tab') {
      this.onClose(true);
      return;
    }
    event.stopPropagation();
    const options = this.visible();
    const inSearch = this.searchable();
    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        this.onClose(true);
        return;
      case 'Enter':
        event.preventDefault();
        if (options[this.active()]) this.choose(options[this.active()]);
        return;
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault();
        if (event.altKey) {
          this.onClose(true);
          return;
        }
        this.move(event.key === 'ArrowDown' ? 1 : -1);
        return;
      case 'PageDown':
      case 'PageUp':
        event.preventDefault();
        this.move(event.key === 'PageDown' ? 8 : -8);
        return;
      case 'Home':
      case 'End':
        if (inSearch && this.query()) return;
        event.preventDefault();
        this.active.set(event.key === 'Home'
          ? nextEnabled(options, -1, 1)
          : nextEnabled(options, options.length, -1));
        this.afterRenderScroll();
        return;
      case ' ':
        if (inSearch) return;
        event.preventDefault();
        if (options[this.active()]) this.choose(options[this.active()]);
        return;
    }
    if (!inSearch && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      this.typeAhead(event.key);
    }
  }

  private move(step: number): void {
    this.active.set(nextEnabled(this.visible(), this.active(), step));
    this.afterRenderScroll();
  }

  private typeAhead(key: string): void {
    this.typeahead += normalizeSearch(key) || key;
    if (this.typeaheadTimer) clearTimeout(this.typeaheadTimer);
    this.typeaheadTimer = setTimeout(() => { this.typeahead = ''; }, 500);
    const position = this.visible().findIndex((option) =>
      !option.disabled && normalizeSearch(option.label).startsWith(this.typeahead));
    if (position >= 0) {
      this.active.set(position);
      this.afterRenderScroll();
    }
  }

  private resetActive(): void {
    const options = this.visible();
    const selected = options.findIndex((option) => option.index === this.selectedIndex() && !option.disabled);
    this.active.set(selected >= 0 && !this.query() ? selected : Math.max(0, nextEnabled(options, -1, 1)));
  }

  private afterRenderScroll(): void {
    afterNextRender(() => this.scrollActiveIntoView(), { injector: this.injector });
  }

  private scrollActiveIntoView(): void {
    this.host.nativeElement.querySelector('.option.active')?.scrollIntoView({ block: 'nearest' });
  }
}

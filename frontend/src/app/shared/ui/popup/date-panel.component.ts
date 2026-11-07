import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal
} from '@angular/core';
import { MONTH_NAMES } from '../../utils/calendar-date';
import {
  addDays,
  addMonths,
  browserToday,
  clampToRange,
  isWithinRange,
  monthGrid,
  parseIso
} from './native-control.logic';

const WEEKDAYS = [
  ['Dom', 'Domingo'], ['Lun', 'Lunes'], ['Mar', 'Martes'], ['Mié', 'Miércoles'],
  ['Jue', 'Jueves'], ['Vie', 'Viernes'], ['Sáb', 'Sábado']
] as const;

/** Calendario de un `<input type="date">`, igual en todos los sistemas. */
@Component({
  selector: 'app-date-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <button type="button" class="nav" aria-label="Mes anterior" (click)="shift(-1)">
        <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <span class="title" aria-live="polite">{{ monthName() }}</span>
      <input class="year" type="number" min="1900" max="2100" aria-label="Año"
        [value]="view().year" (change)="setYear($event)" (keydown.enter)="setYear($event); $event.preventDefault()" />
      <button type="button" class="nav" aria-label="Mes siguiente" (click)="shift(1)">
        <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    </header>
    <table role="grid" [attr.aria-label]="name() + ': ' + monthName() + ' de ' + view().year">
      <thead><tr>
        @for (day of weekdays; track day[0]) { <th scope="col" [attr.abbr]="day[1]">{{ day[0] }}</th> }
      </tr></thead>
      <tbody (keydown)="onGridKey($event)">
        @for (week of grid(); track $index) {
          <tr>
            @for (date of week; track $index) {
              <td [attr.role]="'gridcell'" [attr.aria-selected]="date && date === selected() ? 'true' : null">
                @if (date) {
                  <button type="button" class="day" [attr.data-date]="date"
                    [attr.tabindex]="date === focused() ? 0 : -1"
                    [class.selected]="date === selected()"
                    [class.today]="date === today"
                    [attr.aria-current]="date === today ? 'date' : null"
                    [attr.aria-label]="dayLabel(date)"
                    [disabled]="!allowed(date)"
                    (click)="pick(date)">{{ dayNumber(date) }}</button>
                }
              </td>
            }
          </tr>
        }
      </tbody>
    </table>
    <footer class="foot">
      <button type="button" class="link" (click)="pick('')" [hidden]="required()">Limpiar</button>
      <button type="button" class="link" [disabled]="!allowed(today)" (click)="pick(today)">Hoy</button>
    </footer>
  `,
  styles: [`
    :host {
      box-sizing: border-box; display: block; width: 300px; max-width: 100%; padding: 10px;
      background: var(--bg-neutral-surface); color: var(--text);
      border: 1px solid var(--border-neutral-border); border-radius: var(--ui-radius-control, 10px);
      box-shadow: 0 12px 30px rgba(12, 26, 19, .18); font-size: .8125rem;
    }
    .head { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
    .title { flex: 1 1 auto; min-width: 0; font-weight: 700; text-align: center; }
    .nav, .day, .link { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; }
    .nav { display: grid; place-items: center; width: 34px; height: 34px; flex: 0 0 auto; border-radius: 8px; }
    .nav:hover, .link:hover:not(:disabled), .day:hover:not(:disabled):not(.selected) { background: var(--bg-accent-subtle); }
    .year {
      box-sizing: border-box; width: 72px; min-height: 34px; padding: 4px 6px; font: inherit; text-align: center;
      color: var(--text); background: var(--bg-neutral-surface); border: 1px solid var(--border-neutral-border); border-radius: 8px;
    }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th { padding: 4px 0; color: var(--text-neutral-muted); font-size: .6875rem; font-weight: 700; text-align: center; }
    td { padding: 1px; text-align: center; }
    .day { display: block; width: 100%; aspect-ratio: 1; max-height: 40px; border-radius: 8px; }
    .day.today { font-weight: 800; box-shadow: inset 0 0 0 1px var(--border-accent-strong); }
    .day.selected { background: var(--text-accent-strong); color: var(--bg-neutral-surface); font-weight: 700; }
    .day:disabled { color: var(--text-neutral-muted); opacity: .5; cursor: not-allowed; }
    .foot { display: flex; justify-content: space-between; gap: 8px; margin-top: 6px; }
    .foot .link:only-child, .foot [hidden] + .link { margin-inline-start: auto; }
    .link { min-height: 34px; padding: 4px 10px; border-radius: 8px; color: var(--text-accent-strong); font-weight: 700; }
    .link[hidden] { display: none; }
    .link:disabled { color: var(--text-neutral-muted); cursor: not-allowed; }
    button:focus-visible, .year:focus-visible { outline: 2px solid var(--text-accent-strong); outline-offset: 1px; }
    @media (forced-colors: active) {
      :host { border-color: CanvasText; }
      .day.selected { forced-color-adjust: none; background: Highlight; color: HighlightText; }
    }
    @media (max-width: 700px), (pointer: coarse) {
      .nav, .link, .year { min-height: 44px; }
      .nav { width: 44px; height: 44px; }
      .year { font-size: 16px; }
      .day { min-height: 38px; }
    }
  `]
})
export class DatePanelComponent {
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly weekdays = WEEKDAYS;
  readonly today = browserToday();
  readonly name = signal('Fecha');
  readonly selected = signal('');
  readonly min = signal('');
  readonly max = signal('');
  readonly required = signal(false);
  readonly focused = signal(this.today);
  readonly view = computed(() => parseIso(this.focused()) ?? parseIso(this.today)!);
  readonly grid = computed(() => monthGrid(this.view().year, this.view().month));
  readonly monthName = computed(() => MONTH_NAMES[this.view().month]);

  onChoose: (value: string) => void = () => undefined;
  onClose: (restoreFocus: boolean) => void = () => undefined;

  configure(config: { name: string; value: string; min: string; max: string; required: boolean }): void {
    this.name.set(config.name);
    this.selected.set(parseIso(config.value) ? config.value : '');
    this.min.set(config.min);
    this.max.set(config.max);
    this.required.set(config.required);
    this.focused.set(this.selected() || clampToRange(this.today, config.min, config.max));
    this.focusDay();
  }

  allowed(date: string): boolean {
    return isWithinRange(date, this.min(), this.max());
  }

  dayNumber(date: string): number {
    return parseIso(date)?.day ?? 0;
  }

  dayLabel(date: string): string {
    const parts = parseIso(date);
    return parts ? `${parts.day} de ${MONTH_NAMES[parts.month].toLowerCase()} de ${parts.year}` : date;
  }

  pick(date: string): void {
    if (date === '' || this.allowed(date)) this.onChoose(date);
  }

  shift(months: number): void {
    this.focused.set(addMonths(this.focused(), months));
  }

  setYear(event: Event): void {
    const year = Number((event.target as HTMLInputElement).value);
    if (!Number.isInteger(year) || year < 1900 || year > 2100) return;
    this.focused.set(addMonths(this.focused(), (year - this.view().year) * 12));
  }

  onGridKey(event: KeyboardEvent): void {
    const current = this.focused();
    const weekday = this.weekdayOf(current);
    const moves: Record<string, () => string> = {
      ArrowLeft: () => addDays(current, -1),
      ArrowRight: () => addDays(current, 1),
      ArrowUp: () => addDays(current, -7),
      ArrowDown: () => addDays(current, 7),
      Home: () => addDays(current, -weekday),
      End: () => addDays(current, 6 - weekday),
      PageUp: () => addMonths(current, event.shiftKey ? -12 : -1),
      PageDown: () => addMonths(current, event.shiftKey ? 12 : 1)
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    this.focused.set(move());
    this.focusDay();
  }

  /* Igual que en el selector: lo que pasa aquí no llega al formulario ni al modal. */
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
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      this.onClose(true);
    } else if (event.key === 'Tab') {
      this.keepTabInside(event);
    }
  }

  private keepTabInside(event: KeyboardEvent): void {
    const items = Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>(
      'button:not(:disabled):not([hidden]):not([tabindex="-1"]), input'));
    if (!items.length) return;
    const active = this.host.nativeElement.ownerDocument.activeElement;
    const edge = event.shiftKey ? items[0] : items[items.length - 1];
    if (active === edge) {
      event.preventDefault();
      (event.shiftKey ? items[items.length - 1] : items[0]).focus();
    }
  }

  private weekdayOf(date: string): number {
    const parts = parseIso(date)!;
    const value = new Date(Date.UTC(2000, 0, 1));
    value.setUTCFullYear(parts.year, parts.month, parts.day);
    return value.getUTCDay();
  }

  private focusDay(): void {
    afterNextRender(() => {
      const root = this.host.nativeElement;
      const day = root.querySelector<HTMLElement>(`[data-date="${this.focused()}"]`);
      // Un día fuera de rango no admite foco; el calendario sigue siendo operable.
      (day && !day.hasAttribute('disabled') ? day : root.querySelector<HTMLElement>('.nav'))?.focus({ preventScroll: true });
    }, { injector: this.injector });
  }
}

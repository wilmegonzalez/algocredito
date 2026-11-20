/**
 * Lectura y escritura sobre los controles nativos.
 *
 * El `<select>` y el `<input type="date">` siguen siendo la única fuente de
 * verdad: el menú de la aplicación solo los lee y, al elegir, cambia su valor y
 * emite los mismos eventos que el navegador. Por eso `ngModel`, `ngValue`,
 * `required`, `(change)` y las pruebas no notan la diferencia.
 */
export interface SelectPanelOption {
  /** Posición real en `select.options`; también identifica el `ngValue`. */
  index: number;
  label: string;
  group: string | null;
  disabled: boolean;
}

export const SEARCH_THRESHOLD = 8;

export function isEnhanceableSelect(element: unknown): element is HTMLSelectElement {
  return element instanceof HTMLSelectElement
    && !element.multiple
    && element.size <= 1
    && !element.disabled
    && !element.hasAttribute('data-native-picker');
}

export function isEnhanceableDate(element: unknown): element is HTMLInputElement {
  return element instanceof HTMLInputElement
    && element.type === 'date'
    && !element.disabled
    && !element.readOnly
    && !element.hasAttribute('data-native-picker');
}

export function readSelectOptions(select: HTMLSelectElement): SelectPanelOption[] {
  const options: SelectPanelOption[] = [];
  Array.from(select.options).forEach((option, index) => {
    if (option.hidden) return;
    const parent = option.parentElement;
    const group = parent instanceof HTMLOptGroupElement ? parent : null;
    options.push({
      index,
      label: (option.label || option.text).trim(),
      group: group?.label ?? null,
      disabled: option.disabled || group?.disabled === true
    });
  });
  return options;
}

/** Devuelve si hubo cambio: elegir lo ya elegido no emite eventos, como el nativo. */
export function applySelectIndex(select: HTMLSelectElement, index: number): boolean {
  if (select.selectedIndex === index) return false;
  select.selectedIndex = index;
  emitNativeEvents(select);
  return true;
}

export function applyDateValue(input: HTMLInputElement, value: string): boolean {
  if (input.value === value) return false;
  input.value = value;
  emitNativeEvents(input);
  return true;
}

function emitNativeEvents(element: HTMLElement): void {
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

export function normalizeSearch(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

export function filterOptions(options: readonly SelectPanelOption[], query: string): SelectPanelOption[] {
  const needle = normalizeSearch(query);
  return needle ? options.filter((option) => normalizeSearch(option.label).includes(needle)) : [...options];
}

/** Siguiente opción elegible en la dirección indicada; sin dar la vuelta. */
export function nextEnabled(options: readonly SelectPanelOption[], from: number, step: number): number {
  let candidate = -1;
  const direction = Math.sign(step);
  for (let i = from + direction, moved = 0; i >= 0 && i < options.length; i += direction) {
    if (options[i].disabled) continue;
    candidate = i;
    moved += 1;
    if (moved >= Math.abs(step)) break;
  }
  return candidate === -1 ? from : candidate;
}

export function controlAccessibleName(control: HTMLSelectElement | HTMLInputElement): string {
  const label = control.getAttribute('aria-label')?.trim();
  if (label) return label;
  const labelledBy = control.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy.split(/\s+/)
      .map((id) => control.ownerDocument.getElementById(id)?.textContent?.trim() ?? '')
      .filter(Boolean).join(' ');
    if (text) return text;
  }
  const own = control.labels?.[0];
  if (own) {
    // El texto de la etiqueta sin el contenido del propio control ni sus hermanos.
    const clone = own.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('select, input, textarea, button, small').forEach((node) => node.remove());
    const text = clone.textContent?.replace(/\s+/g, ' ').trim();
    if (text) return text;
  }
  return control.title || 'Seleccionar';
}

/* ---------- Calendario: siempre cadenas AAAA-MM-DD, sin husos horarios. ---------- */

export function isoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseIso(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
  const date = new Date(Date.UTC(2000, month, day));
  date.setUTCFullYear(year);
  return date.getUTCMonth() === month && date.getUTCDate() === day ? { year, month, day } : null;
}

export function addDays(value: string, days: number): string {
  const parts = parseIso(value);
  if (!parts) return value;
  const date = new Date(Date.UTC(2000, parts.month, parts.day));
  date.setUTCFullYear(parts.year);
  date.setUTCDate(date.getUTCDate() + days);
  return isoDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function daysInMonth(year: number, month: number): number {
  const date = new Date(Date.UTC(2000, month + 1, 0));
  date.setUTCFullYear(year, month + 1, 0);
  return date.getUTCDate();
}

/** Mismo día en otro mes; si no existe (31 → febrero), el último del mes. */
export function addMonths(value: string, months: number): string {
  const parts = parseIso(value);
  if (!parts) return value;
  const total = parts.year * 12 + parts.month + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  return isoDate(year, month, Math.min(parts.day, daysInMonth(year, month)));
}

/** Filas de semana (domingo primero, como en República Dominicana); null fuera del mes. */
export function monthGrid(year: number, month: number): (string | null)[][] {
  const first = new Date(Date.UTC(2000, 0, 1));
  first.setUTCFullYear(year, month, 1);
  const cells: (string | null)[] = Array.from({ length: first.getUTCDay() }, () => null);
  for (let day = 1; day <= daysInMonth(year, month); day += 1) cells.push(isoDate(year, month, day));
  while (cells.length % 7) cells.push(null);
  const rows: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));
  return rows;
}

export function isWithinRange(value: string, min: string, max: string): boolean {
  return (!min || value >= min) && (!max || value <= max);
}

export function clampToRange(value: string, min: string, max: string): string {
  if (min && value < min) return min;
  if (max && value > max) return max;
  return value;
}

export function browserToday(now = new Date()): string {
  return isoDate(now.getFullYear(), now.getMonth(), now.getDate());
}

/* ---------- Rangos «Desde/Hasta»: solo presentación; no añade restricciones. ---------- */

export type DateRangeRole = 'start' | 'end';

const RANGE_START = new Set(['desde', 'from', 'start', 'inicio', 'begin']);
const RANGE_END = new Set(['hasta', 'to', 'until', 'end', 'fin', 'al']);

function rangeWords(text: string): string[] {
  return normalizeSearch(text.replace(/([a-z])([A-Z])/g, '$1 $2')).split(/[^a-z]+/).filter(Boolean);
}

/** Si el campo es el inicio o el fin de un rango, por su nombre o su etiqueta. */
export function dateRangeRole(input: HTMLInputElement): DateRangeRole | null {
  const words = [...rangeWords(input.name || ''), ...rangeWords(controlAccessibleName(input))];
  const start = words.some((word) => RANGE_START.has(word));
  const end = words.some((word) => RANGE_END.has(word));
  return start === end ? null : start ? 'start' : 'end';
}

/**
 * El otro extremo del rango: el campo de fecha contiguo, dentro del mismo grupo
 * cercano (fila de filtros o formulario), con el papel opuesto.
 */
export function dateRangePartner(input: HTMLInputElement): { role: DateRangeRole; partner: HTMLInputElement } | null {
  const role = dateRangeRole(input);
  if (!role) return null;
  let scope: HTMLElement | null = input.parentElement;
  for (let depth = 0; scope && depth < 4; depth += 1, scope = scope.parentElement) {
    const dates = Array.from(scope.querySelectorAll<HTMLInputElement>('input[type="date"]'));
    if (dates.length < 2) continue;
    const candidate = dates[dates.indexOf(input) + (role === 'start' ? 1 : -1)];
    if (candidate && dateRangeRole(candidate) === (role === 'start' ? 'end' : 'start')) return { role, partner: candidate };
    return null;
  }
  return null;
}

/** DD/MM/AAAA para mostrar; el valor del control sigue siendo AAAA-MM-DD. */
export function displayDate(value: string): string {
  const parts = parseIso(value);
  return parts ? `${String(parts.day).padStart(2, '0')}/${String(parts.month + 1).padStart(2, '0')}/${String(parts.year).padStart(4, '0')}` : '';
}

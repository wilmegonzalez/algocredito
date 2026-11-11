import {AfterViewInit, Directive, ElementRef, NgZone, OnDestroy, inject} from '@angular/core';

const SELECTOR = '.table-wrap, .table-wrapper, .table-scroll';
const ATTRIBUTES = ['tabindex', 'role', 'aria-labelledby'] as const;
type Original = Record<typeof ATTRIBUTES[number], string | null>;
interface Region { table: HTMLTableElement; original: Original; generatedLabel: string | null; }

/** Solo presentación: habilita el scroll nativo por teclado en tablas que lo necesitan. */
@Directive({selector: '[appAccessibleTables]', standalone: true})
export class AccessibleTablesDirective implements AfterViewInit, OnDestroy {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly zone = inject(NgZone);
  private readonly regions = new Map<HTMLElement, Region>();
  private readonly headings = new Map<HTMLElement, string>();
  private resize?: ResizeObserver;
  private mutations?: MutationObserver;
  private frame = 0;
  private sequence = 0;
  private destroyed = false;

  ngAfterViewInit(): void {
    if (typeof MutationObserver === 'undefined' || typeof ResizeObserver === 'undefined') return;
    this.zone.runOutsideAngular(() => {
      this.resize = new ResizeObserver(this.schedule);
      this.mutations = new MutationObserver(this.schedule);
      this.mutations.observe(this.host, {subtree: true, childList: true, characterData: true,
        attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-label', 'aria-labelledby']});
      this.host.addEventListener('keydown', this.onKeydown);
      this.schedule();
      void this.host.ownerDocument.fonts?.ready.then(this.schedule);
    });
  }

  private readonly schedule = (): void => {
    if (this.destroyed || this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.refresh(); });
  };

  private refresh(): void {
    for (const [element, state] of this.regions) {
      if (!this.host.contains(element) || element.querySelector('table') !== state.table) {
        this.release(element, state);
        this.regions.delete(element);
      }
    }
    for (const [heading, id] of this.headings) {
      if (!this.host.contains(heading)) { if (heading.id === id) heading.removeAttribute('id'); this.headings.delete(heading); }
    }
    for (const element of this.host.querySelectorAll<HTMLElement>(SELECTOR)) {
      const table = element.querySelector('table');
      if (!table || table.closest(SELECTOR) !== element) continue;
      // Un tabindex negativo explícito puede expresar una decisión del módulo.
      if (!this.regions.has(element) && element.hasAttribute('tabindex') && element.tabIndex < 0) continue;
      let state = this.regions.get(element);
      if (!state) {
        state = {table, original: Object.fromEntries(ATTRIBUTES.map(a => [a, element.getAttribute(a)])) as Original, generatedLabel: null};
        this.regions.set(element, state);
        this.resize?.observe(element); this.resize?.observe(table);
      }
      const overflow = element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1
        && ['auto', 'scroll'].includes(getComputedStyle(element).overflowX);
      this.attribute(element, 'tabindex', overflow ? '0' : '-1');
      if (state.original.role === null) this.attribute(element, 'role', overflow ? 'region' : null);
      if (element.hasAttribute('aria-label')) {
        if (state.generatedLabel) { this.attribute(element, 'aria-labelledby', state.original['aria-labelledby']); state.generatedLabel = null; }
      } else if (overflow && (!element.hasAttribute('aria-labelledby') || element.getAttribute('aria-labelledby') === state.generatedLabel)) {
        const heading = table.caption ?? this.precedingHeading(element);
        if (heading) {
          if (!heading.id) {
            let id: string;
            do { id = `ac-table-heading-${++this.sequence}`; } while (this.host.ownerDocument.getElementById(id));
            heading.id = id; this.headings.set(heading, id);
          }
          this.attribute(element, 'aria-labelledby', heading.id); state.generatedLabel = heading.id;
        }
      } else if (!overflow && state.generatedLabel) {
        this.attribute(element, 'aria-labelledby', state.original['aria-labelledby']); state.generatedLabel = null;
      }
    }
  }

  // WebKit no desplaza siempre un div enfocado con flechas: solo atender la región,
  // nunca controles de una celda. Tab/Shift+Tab conservan el recorrido nativo.
  private readonly onKeydown = (event: KeyboardEvent): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    const region = event.target;
    if (!(region instanceof HTMLElement) || !this.regions.has(region)
      || this.host.ownerDocument.activeElement !== region || region.tabIndex !== 0) return;
    if (region.scrollWidth <= region.clientWidth + 1) return;
    region.scrollBy({left: event.key === 'ArrowRight' ? 64 : -64, behavior: 'auto'});
    event.preventDefault();
  };

  private precedingHeading(element: HTMLElement): HTMLElement | null {
    for (let scope = element.parentElement; scope && this.host.contains(scope); scope = scope.parentElement) {
      const headings = [...scope.querySelectorAll<HTMLElement>('h1,h2,h3,h4')]
        .filter(h => Boolean(h.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING));
      if (headings.length) return headings[headings.length - 1];
    }
    return null;
  }

  private attribute(element: HTMLElement, name: string, value: string | null): void {
    if (element.getAttribute(name) === value) return;
    if (value === null) element.removeAttribute(name); else element.setAttribute(name, value);
  }

  private release(element: HTMLElement, state: Region): void {
    this.resize?.unobserve(element); this.resize?.unobserve(state.table);
    for (const name of ATTRIBUTES) this.attribute(element, name, state.original[name]);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.host.removeEventListener('keydown', this.onKeydown);
    cancelAnimationFrame(this.frame);
    this.resize?.disconnect(); this.mutations?.disconnect();
    for (const [element, state] of this.regions) this.release(element, state);
    for (const [heading, id] of this.headings) if (heading.id === id) heading.removeAttribute('id');
    this.regions.clear(); this.headings.clear();
  }
}

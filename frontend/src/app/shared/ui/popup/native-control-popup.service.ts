import type { OverlayRef } from '@angular/cdk/overlay';
import { DOCUMENT, Injectable, Injector, NgZone, OnDestroy, inject } from '@angular/core';
import { isEnhanceableDate, isEnhanceableSelect } from './native-control.logic';

type Control = HTMLSelectElement | HTMLInputElement;

const DATE_ICON_ZONE = 40;
const TAP_TOLERANCE = 10;
const SELECT_OPEN_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Enter', ' ', 'F4']);
const DATE_OPEN_KEYS = new Set(['F4', ' ']);

/**
 * Sustituye los menús que pinta el sistema operativo en todos los `<select>` y
 * `<input type="date">`, sin tocar las plantillas.
 *
 * Por qué delegación y no un componente nuevo en cada formulario: son 299 selects
 * en 84 archivos con `ngValue`, `required`, `(change)` y referencias de plantilla.
 * El control nativo se conserva como fuente de verdad y etiqueta del campo; solo
 * se intercepta el gesto que abriría su menú. Cualquier control nuevo queda cubierto,
 * y `data-native-picker` lo excluye cuando el menú del sistema sea preferible.
 *
 * Fuera de alcance, con su menú nativo: `select[multiple]`, `time` y `datetime-local`.
 */
@Injectable({ providedIn: 'root' })
export class NativeControlPopupService implements OnDestroy {
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly zone = inject(NgZone);

  private started = false;
  private overlay: OverlayRef | null = null;
  private control: Control | null = null;
  private observer: MutationObserver | null = null;
  private touchStart: { x: number; y: number } | null = null;
  private popups: typeof import('./native-control-overlay') | null = null;
  /** Termina cuando el menú propio está listo; antes, el control usa el del sistema. */
  ready: Promise<void> = Promise.resolve();

  /** Se llama una vez al arrancar la aplicación. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.ready = import('./native-control-overlay')
      .then((module) => { this.popups = module; })
      .catch(() => undefined);
    this.zone.runOutsideAngular(() => {
      const options = { capture: true } as const;
      this.document.addEventListener('mousedown', this.onMouseDown, options);
      this.document.addEventListener('click', this.onClick, options);
      this.document.addEventListener('keydown', this.onKeyDown, options);
      this.document.addEventListener('touchstart', this.onTouchStart, { capture: true, passive: true });
      this.document.addEventListener('touchend', this.onTouchEnd, { capture: true, passive: false });
    });
  }

  ngOnDestroy(): void {
    this.close(false);
    const options = { capture: true } as const;
    this.document.removeEventListener('mousedown', this.onMouseDown, options);
    this.document.removeEventListener('click', this.onClick, options);
    this.document.removeEventListener('keydown', this.onKeyDown, options);
    this.document.removeEventListener('touchstart', this.onTouchStart, options);
    this.document.removeEventListener('touchend', this.onTouchEnd, options);
  }

  private readonly onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0 || !this.popups) return;
    const target = event.target;
    if (this.overlay && !this.overlay.hostElement.contains(target as Node)) {
      const sameControl = target === this.control;
      this.close(sameControl);
      if (sameControl) {
        event.preventDefault();
        return;
      }
    }
    if (isEnhanceableSelect(target)) {
      event.preventDefault();
      this.open(target);
    } else if (isEnhanceableDate(target) && this.inDateIcon(target, event.clientX)) {
      event.preventDefault();
      this.open(target);
    }
  };

  /** Firefox abre su calendario con el clic, no con mousedown. */
  private readonly onClick = (event: MouseEvent): void => {
    if (this.popups && isEnhanceableDate(event.target)) event.preventDefault();
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target;
    if (event.ctrlKey || event.metaKey || !this.popups) return;
    if (isEnhanceableSelect(target)) {
      if (SELECT_OPEN_KEYS.has(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        this.open(target);
      }
    } else if (isEnhanceableDate(target)) {
      if (DATE_OPEN_KEYS.has(event.key) || (event.altKey && event.key === 'ArrowDown')) {
        event.preventDefault();
        event.stopPropagation();
        this.open(target);
      }
    }
  };

  private readonly onTouchStart = (event: TouchEvent): void => {
    const touch = event.touches[0];
    this.touchStart = touch ? { x: touch.clientX, y: touch.clientY } : null;
  };

  /** Solo un toque: arrastrar sobre el campo sigue desplazando la página. */
  private readonly onTouchEnd = (event: TouchEvent): void => {
    const target = event.target;
    if (!this.popups || (!isEnhanceableSelect(target) && !isEnhanceableDate(target))) return;
    const touch = event.changedTouches[0];
    if (!touch || !this.touchStart) return;
    if (Math.hypot(touch.clientX - this.touchStart.x, touch.clientY - this.touchStart.y) > TAP_TOLERANCE) return;
    if (event.cancelable) event.preventDefault();
    if (this.control === target) this.close(true);
    else this.open(target);
  };

  private readonly onScroll = (event: Event): void => {
    if (!this.overlay || !this.control) return;
    if (event.target instanceof Node && this.overlay.hostElement.contains(event.target)) return;
    const rect = this.control.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > this.document.defaultView!.innerHeight) {
      this.zone.run(() => this.close(false));
      return;
    }
    this.overlay.updatePosition();
  };

  private inDateIcon(input: HTMLInputElement, clientX: number): boolean {
    const rect = input.getBoundingClientRect();
    const rtl = getComputedStyle(input).direction === 'rtl';
    return rtl ? clientX - rect.left <= DATE_ICON_ZONE : rect.right - clientX <= DATE_ICON_ZONE;
  }

  private open(control: Control): void {
    const popups = this.popups;
    if (!popups) return;
    this.zone.run(() => {
      this.close(false);
      const callbacks = { close: (restoreFocus: boolean) => this.close(restoreFocus) };
      const overlay = popups.createPopupOverlay(this.injector, control);
      overlay.detachments().subscribe(() => this.afterDetach());
      this.control = control;
      this.overlay = overlay;
      if (control instanceof HTMLSelectElement) {
        this.observer = popups.attachSelectPanel(overlay, this.injector, this.zone, control, callbacks);
      } else {
        popups.attachDatePanel(overlay, this.injector, control, callbacks);
      }
      control.setAttribute('aria-expanded', 'true');
      this.document.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
    });
  }

  private close(restoreFocus: boolean): void {
    const control = this.control;
    this.overlay?.dispose();
    this.afterDetach();
    if (restoreFocus && control?.isConnected) control.focus({ preventScroll: true });
  }

  private afterDetach(): void {
    this.control?.removeAttribute('aria-expanded');
    this.observer?.disconnect();
    this.observer = null;
    this.overlay = null;
    this.control = null;
    this.document.removeEventListener('scroll', this.onScroll, { capture: true });
  }
}

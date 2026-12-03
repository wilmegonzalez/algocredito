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
  /** El clic que sigue a cerrar con el icono no debe volver a abrir. */
  private closedByMouseDown: EventTarget | null = null;
  private popups: typeof import('./native-control-overlay') | null = null;
  private datePanel: import('./native-control-overlay').DatePanelHandle | null = null;
  private loading: Promise<boolean> | null = null;
  /** Termina cuando el menú propio está listo; antes, el control usa el del sistema. */
  ready: Promise<void> = Promise.resolve();

  /** Se llama una vez al arrancar la aplicación. */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.load();
    this.zone.runOutsideAngular(() => {
      const options = { capture: true } as const;
      this.document.addEventListener('mousedown', this.onMouseDown, options);
      this.document.addEventListener('click', this.onClick, options);
      this.document.addEventListener('keydown', this.onKeyDown, options);
      this.document.addEventListener('focusin', this.onFocusIn, options);
      this.document.addEventListener('touchstart', this.onTouchStart, { capture: true, passive: true });
      this.document.addEventListener('touchend', this.onTouchEnd, { capture: true, passive: false });
    });
  }

  /**
   * Carga el menú propio. Si falla (red, o fragmento de una versión anterior tras publicar otra),
   * el siguiente gesto vuelve a intentarlo en lugar de quedar para siempre con el menú del sistema.
   */
  private load(): Promise<boolean> {
    if (this.popups) return Promise.resolve(true);
    if (this.loading) return this.loading;
    const attempt = import('./native-control-overlay')
      .then((module) => { this.popups = module; return true; })
      .catch(() => false)
      .finally(() => { this.loading = null; });
    this.loading = attempt;
    this.ready = attempt.then(() => undefined);
    return attempt;
  }

  /**
   * Gesto de apertura antes de que el menú propio esté listo: se espera a cargarlo y se abre ese,
   * en vez de mostrar por un instante el menú del sistema sin estilos. Si no carga, se abre el del sistema.
   */
  private openWhenReady(control: Control): void {
    void this.load().then((loaded) => {
      if (!control.isConnected || !(isEnhanceableSelect(control) || isEnhanceableDate(control))) return;
      if (loaded) this.open(control);
      else this.nativeFallback(control);
    });
  }

  private nativeFallback(control: Control): void {
    control.focus({ preventScroll: true });
    try { (control as { showPicker?: () => void }).showPicker?.(); } catch { /* sin activación del usuario: queda enfocado */ }
  }

  ngOnDestroy(): void {
    this.close(false);
    const options = { capture: true } as const;
    this.document.removeEventListener('mousedown', this.onMouseDown, options);
    this.document.removeEventListener('click', this.onClick, options);
    this.document.removeEventListener('keydown', this.onKeyDown, options);
    this.document.removeEventListener('focusin', this.onFocusIn, options);
    this.document.removeEventListener('touchstart', this.onTouchStart, options);
    this.document.removeEventListener('touchend', this.onTouchEnd, options);
  }

  private readonly onMouseDown = (event: MouseEvent): void => {
    this.closedByMouseDown = null;
    if (event.button !== 0) return;
    const target = event.target;
    if (!this.popups) {
      if (isEnhanceableSelect(target) || (isEnhanceableDate(target) && this.inDateIcon(target, event.clientX))) {
        event.preventDefault();
        this.openWhenReady(target);
      }
      return;
    }
    if (this.overlay && !this.overlay.hostElement.contains(target as Node)) {
      const sameControl = target === this.control;
      // Dentro del texto de la fecha abierta se sigue escribiendo: el calendario no se cierra.
      if (sameControl && isEnhanceableDate(target) && !this.inDateIcon(target, event.clientX)) return;
      this.close(sameControl);
      if (sameControl) {
        this.closedByMouseDown = target;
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

  /**
   * Un clic en cualquier parte del campo de fecha abre el calendario, sin quitar
   * el foco: se puede elegir el día o seguir escribiendo DD/MM/AAAA.
   * Además evita el calendario propio de Firefox, que se abre con el clic.
   */
  private readonly onClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!this.popups || !isEnhanceableDate(target)) return;
    event.preventDefault();
    const justClosed = this.closedByMouseDown === target;
    this.closedByMouseDown = null;
    if (!justClosed && this.control !== target) this.open(target, false);
  };

  /** Salir del campo con Tab, o enfocar otra cosa, cierra el calendario abierto con el ratón. */
  private readonly onFocusIn = (event: FocusEvent): void => {
    if (!this.overlay || !this.control) return;
    const target = event.target as Node;
    if (target === this.control || this.overlay.hostElement.contains(target)) return;
    // Safari no enfoca un botón al hacer clic: el foco pasa al contenedor
    // enfocable más cercano, que en un diálogo es el propio diálogo, el que
    // contiene el panel. Eso no es salir del calendario; cerrarlo aquí se
    // comía el clic en «Hoy» o en un día. Un clic de verdad fuera lo cierra
    // el manejador de `mousedown`.
    if (target.contains(this.overlay.hostElement)) return;
    this.zone.run(() => this.close(false));
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target;
    if (event.ctrlKey || event.metaKey) return;
    if (!this.popups) {
      if (isEnhanceableSelect(target) && SELECT_OPEN_KEYS.has(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        this.openWhenReady(target);
      }
      return;
    }
    if (isEnhanceableSelect(target)) {
      if (SELECT_OPEN_KEYS.has(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        this.open(target);
      }
    } else if (isEnhanceableDate(target)) {
      const openHere = this.control === target && this.datePanel;
      if (openHere && event.key === 'Escape') {
        // Solo cierra el calendario: el modal que contiene el campo sigue abierto.
        event.preventDefault();
        event.stopPropagation();
        this.close(true);
      } else if (DATE_OPEN_KEYS.has(event.key) || (event.altKey && event.key === 'ArrowDown')) {
        event.preventDefault();
        event.stopPropagation();
        if (openHere) this.zone.run(() => this.datePanel?.focusGrid());
        else this.open(target);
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
    if (!isEnhanceableSelect(target) && !isEnhanceableDate(target)) return;
    const touch = event.changedTouches[0];
    if (!touch || !this.touchStart) return;
    if (Math.hypot(touch.clientX - this.touchStart.x, touch.clientY - this.touchStart.y) > TAP_TOLERANCE) return;
    if (event.cancelable) event.preventDefault();
    if (!this.popups) { this.openWhenReady(target); return; }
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

  private open(control: Control, focusPanel = true): void {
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
        this.datePanel = popups.attachDatePanel(overlay, this.injector, control, callbacks, focusPanel);
      }
      control.setAttribute('aria-expanded', 'true');
      if (control instanceof HTMLInputElement) control.setAttribute('aria-haspopup', 'dialog');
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
    this.datePanel = null;
    this.overlay = null;
    this.control = null;
    this.document.removeEventListener('scroll', this.onScroll, { capture: true });
  }
}

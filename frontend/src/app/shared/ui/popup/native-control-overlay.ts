import { createFlexibleConnectedPositionStrategy, createNoopScrollStrategy, createOverlayRef, OverlayRef } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import { Injector, NgZone } from '@angular/core';
import { DatePanelComponent } from './date-panel.component';
import { SelectPanelComponent } from './select-panel.component';
import { applyDateValue, applySelectIndex, controlAccessibleName, dateRangePartner, readSelectOptions } from './native-control.logic';

/*
 * Se carga aparte (import dinámico): el CDK y los paneles no pesan en el arranque.
 * Mientras no llega, o si falla la descarga, el control usa su menú nativo.
 */
const POPUP_MARGIN = 8;
const POPUP_MAX_HEIGHT = 340;

export interface PopupCallbacks {
  /** Cierra el panel; con `true` devuelve el foco al control. */
  close(restoreFocus: boolean): void;
}

export function createPopupOverlay(injector: Injector, control: HTMLSelectElement | HTMLInputElement): OverlayRef {
  const document = control.ownerDocument;
  const view = document.defaultView!;
  const rect = control.getBoundingClientRect();
  const available = Math.max(rect.top, view.innerHeight - rect.bottom) - POPUP_MARGIN * 2;
  const dialog = control.closest('[role="dialog"],[role="alertdialog"]');
  const positionStrategy = createFlexibleConnectedPositionStrategy(injector, control)
    .withPositions([
      { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 4 },
      { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -4 },
      { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 4 },
      { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -4 }
    ])
    .withFlexibleDimensions(false)
    .withPush(true)
    .withViewportMargin(POPUP_MARGIN)
    // Dentro de un modal `aria-modal`, lo que queda fuera no existe para un lector de pantalla.
    .withPopoverLocation({ type: 'parent', element: dialog ?? document.body });
  const overlay = createOverlayRef(injector, {
    positionStrategy,
    scrollStrategy: createNoopScrollStrategy(),
    usePopover: true,
    disposeOnNavigation: true,
    minWidth: control instanceof HTMLSelectElement ? rect.width : undefined,
    maxWidth: `calc(100vw - ${POPUP_MARGIN * 2}px)`,
    panelClass: 'ui-native-popup'
  });
  overlay.overlayElement.style.setProperty('--ui-popup-max-height', `${Math.min(POPUP_MAX_HEIGHT, Math.max(160, available))}px`);
  return overlay;
}

/** Devuelve el observador que mantiene las opciones al día mientras el panel sigue abierto. */
export function attachSelectPanel(
  overlay: OverlayRef,
  injector: Injector,
  zone: NgZone,
  select: HTMLSelectElement,
  callbacks: PopupCallbacks
): MutationObserver {
  const panel = overlay.attach(new ComponentPortal(SelectPanelComponent, null, injector)).instance;
  panel.onChoose = (index) => {
    callbacks.close(true);
    applySelectIndex(select, index);
  };
  panel.onClose = (restoreFocus) => callbacks.close(restoreFocus);
  panel.configure(controlAccessibleName(select), readSelectOptions(select), select.selectedIndex);
  return zone.runOutsideAngular(() => {
    const observer = new MutationObserver((records) => {
      if (!select.isConnected || select.disabled) {
        zone.run(() => callbacks.close(false));
      } else if (records.some((record) => select.contains(record.target))) {
        zone.run(() => {
          panel.refresh(readSelectOptions(select), select.selectedIndex);
          overlay.updatePosition();
        });
      }
    });
    observer.observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'label', 'hidden'] });
    // Un modal o una pantalla que se retira se lleva el select sin que este cambie.
    observer.observe(select.ownerDocument.body, { childList: true, subtree: true });
    return observer;
  });
}

export interface DatePanelHandle {
  /** Lleva el foco a los días del calendario. */
  focusGrid(): void;
}

export function attachDatePanel(
  overlay: OverlayRef,
  injector: Injector,
  input: HTMLInputElement,
  callbacks: PopupCallbacks,
  focusPanel = true
): DatePanelHandle {
  const panel = overlay.attach(new ComponentPortal(DatePanelComponent, null, injector)).instance;
  panel.onChoose = (value) => {
    callbacks.close(true);
    applyDateValue(input, value);
  };
  panel.onClose = (restoreFocus) => callbacks.close(restoreFocus);
  const range = dateRangePartner(input);
  panel.configure({
    name: controlAccessibleName(input),
    value: input.value,
    min: input.min,
    max: input.max,
    required: input.required,
    focus: focusPanel,
    range: range ? { role: range.role, partner: range.partner.value } : null
  });
  // Escribir la fecha a mano con el calendario abierto lo mantiene al día.
  const sync = (): void => { panel.sync(input.value); overlay.updatePosition(); };
  input.addEventListener('input', sync);
  overlay.detachments().subscribe(() => input.removeEventListener('input', sync));
  return { focusGrid: () => panel.focusGrid() };
}

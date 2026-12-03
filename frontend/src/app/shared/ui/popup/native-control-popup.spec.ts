import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { NativeControlPopupService } from './native-control-popup.service';
import {
  addDays,
  addMonths,
  applySelectIndex,
  clampToRange,
  controlAccessibleName,
  dateRangePartner,
  dateRangeRole,
  displayDate,
  filterOptions,
  isEnhanceableDate,
  isEnhanceableSelect,
  monthGrid,
  nextEnabled,
  parseIso,
  browserToday,
  readSelectOptions,
  type SelectPanelOption
} from './native-control.logic';

@Component({
  standalone: true,
  imports: [FormsModule],
  template: `
    <form #f="ngForm">
      <label>Estado <span>obligatorio</span>
        <select name="status" [(ngModel)]="status" required (change)="changes = changes + 1">
          <option value="">Selecciona</option>
          <option [ngValue]="objectA">Activo</option>
          <option [ngValue]="objectB" disabled>Bloqueado</option>
          <option [ngValue]="objectC">Cerrado</option>
        </select>
      </label>
      <select name="many" aria-label="Moneda" [(ngModel)]="currency">
        @for (code of codes; track code) { <option [value]="code">{{ code }}</option> }
      </select>
      <select name="off" aria-label="Apagado" disabled><option>Nada</option></select>
      <select name="multi" aria-label="Varios" multiple [(ngModel)]="multi"><option value="a">A</option></select>
      <label>Desde <input name="from" type="date" [(ngModel)]="from" min="2026-03-05" max="2026-03-20" required /></label>
      <label>Hasta <input name="to" type="date" [(ngModel)]="to" /></label>
      <button type="button" id="next">Siguiente</button>
    </form>
    @if (showDialog()) {
      <div role="dialog" aria-modal="true" aria-label="Diálogo">
        <select name="inner" aria-label="Interior" [(ngModel)]="inner"><option value="x">X</option><option value="y">Y</option></select>
        <input name="when" type="date" aria-label="Vigencia desde" [(ngModel)]="when" />
        <button type="button" class="close-button" (click)="showDialog.set(false)">Cerrar</button>
      </div>
    }`
})
class HostComponent {
  objectA = { id: 'a' };
  objectB = { id: 'b' };
  objectC = { id: 'c' };
  status: unknown = '';
  changes = 0;
  codes = ['DOP', 'USD', 'EUR', 'CAD', 'MXN', 'COP', 'PEN', 'CLP', 'ARS', 'BRL'];
  currency = 'USD';
  multi: string[] = [];
  from = '2026-03-10';
  to = '2026-03-15';
  inner = 'x';
  when = '';
  showDialog = signal(false);
}

const options: SelectPanelOption[] = [
  { index: 0, label: 'Selecciona', group: null, disabled: true },
  { index: 1, label: 'Ángel', group: null, disabled: false },
  { index: 2, label: 'Bloqueado', group: null, disabled: true },
  { index: 3, label: 'Cerrado', group: null, disabled: false }
];

describe('native-control logic', () => {
  it('filtra sin distinguir acentos ni mayúsculas', () => {
    expect(filterOptions(options, 'angel').map((o) => o.index)).toEqual([1]);
    expect(filterOptions(options, '').length).toBe(4);
  });

  it('salta opciones deshabilitadas y no da la vuelta', () => {
    expect(nextEnabled(options, 1, 1)).toBe(3);
    expect(nextEnabled(options, 3, 1)).toBe(3);
    expect(nextEnabled(options, -1, 1)).toBe(1);
    expect(nextEnabled(options, options.length, -1)).toBe(3);
  });

  it('calcula fechas sin depender del huso horario', () => {
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
    expect(parseIso('2026-02-30')).toBeNull();
    expect(clampToRange('2026-01-01', '2026-03-05', '')).toBe('2026-03-05');
  });

  it('arma el mes con domingo primero', () => {
    const grid = monthGrid(2026, 10); // noviembre de 2026 empieza en domingo.
    expect(grid[0][0]).toBe('2026-11-01');
    expect(grid.flat().filter(Boolean).length).toBe(30);
    expect(grid.every((week) => week.length === 7)).toBeTrue();
  });
});

describe('NativeControlPopupService', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const select = (name: string): HTMLSelectElement => root().querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
  const dateInput = (): HTMLInputElement => root().querySelector<HTMLInputElement>('input[type="date"]')!;
  const panel = (): HTMLElement | null => document.querySelector('app-select-panel');
  const calendar = (): HTMLElement | null => document.querySelector('app-date-panel');
  const panelOptions = (): HTMLElement[] => Array.from(panel()?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);

  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const mouseDown = async (element: Element, init: MouseEventInit = {}): Promise<MouseEvent> => {
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...init });
    element.dispatchEvent(event);
    await settle();
    return event;
  };
  const press = async (element: Element, key: string, init: KeyboardEventInit = {}): Promise<KeyboardEvent> => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    element.dispatchEvent(event);
    await settle();
    return event;
  };

  beforeEach(async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [HostComponent] }).compileComponents();
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    await settle();
    const service = TestBed.inject(NativeControlPopupService);
    service.start();
    await service.ready;
  });

  afterEach(async () => {
    // Cierra lo que siga abierto y retira los escuchas de esta instancia de prueba.
    const service = TestBed.inject(NativeControlPopupService) as unknown as { close(restore: boolean): void };
    service.close(false);
    fixture.destroy();
    (fixture.nativeElement as HTMLElement).remove();
  });

  it('un gesto antes de cargar el menú propio espera y abre ese, no el del sistema sin estilos', async () => {
    const service = TestBed.inject(NativeControlPopupService) as unknown as { popups: unknown };
    service.popups = null;
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    select('status').dispatchEvent(event);
    expect(event.defaultPrevented).toBeTrue();
    await TestBed.inject(NativeControlPopupService).ready;
    await settle();
    expect(service.popups).not.toBeNull();
    expect(panel()).not.toBeNull();
  });

  it('si el menú propio no carga, abre el del sistema y reintenta en el siguiente gesto', async () => {
    const service = TestBed.inject(NativeControlPopupService) as unknown as { popups: unknown; load: () => Promise<boolean> };
    const loaded = service.popups;
    const realLoad = service.load;
    service.popups = null;
    let attempts = 0;
    service.load = () => { attempts += 1; return Promise.resolve(false); };
    select('status').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    await settle();
    expect(document.activeElement).toBe(select('status'));
    expect(panel()).toBeNull();
    select('status').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    await settle();
    expect(attempts).toBe(2);
    service.load = realLoad;
    service.popups = loaded;
  });

  it('solo intercepta los controles sencillos y habilitados', () => {
    expect(isEnhanceableSelect(select('status'))).toBeTrue();
    expect(isEnhanceableSelect(select('off'))).toBeFalse();
    expect(isEnhanceableSelect(select('multi'))).toBeFalse();
    expect(isEnhanceableDate(dateInput())).toBeTrue();
    select('status').setAttribute('data-native-picker', '');
    expect(isEnhanceableSelect(select('status'))).toBeFalse();
    select('status').removeAttribute('data-native-picker');
  });

  it('impide el menú del sistema y muestra las mismas opciones', async () => {
    const event = await mouseDown(select('status'));
    expect(event.defaultPrevented).toBeTrue();
    expect(panelOptions().map((o) => o.textContent?.trim())).toEqual(['Selecciona', 'Activo', 'Bloqueado', 'Cerrado']);
    expect(panelOptions()[2].getAttribute('aria-disabled')).toBe('true');
    expect(select('status').getAttribute('aria-expanded')).toBe('true');
    expect(panel()?.querySelector('input')).toBeNull();
    expect(document.activeElement).toBe(panel()!.querySelector('[role="listbox"]'));
  });

  it('elegir conserva ngValue, emite change y devuelve el foco', async () => {
    await mouseDown(select('status'));
    panelOptions()[3].click();
    await settle();
    expect(host.status).toBe(host.objectC);
    expect(host.changes).toBe(1);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(select('status'));
    expect(select('status').hasAttribute('aria-expanded')).toBeFalse();
  });

  it('una opción deshabilitada no se puede elegir', async () => {
    await mouseDown(select('status'));
    panelOptions()[2].click();
    await settle();
    expect(host.status).toBe('');
    expect(panel()).not.toBeNull();
  });

  it('elegir la opción vigente no emite change', async () => {
    await mouseDown(select('status'));
    panelOptions()[1].click();
    await settle();
    expect(host.changes).toBe(1);
    await mouseDown(select('status'));
    expect(panelOptions()[1].getAttribute('aria-selected')).toBe('true');
    panelOptions()[1].click();
    await settle();
    expect(host.changes).toBe(1);
    expect(host.status).toBe(host.objectA);
  });

  it('funciona con teclado: abrir, moverse, elegir y Escape', async () => {
    const select_ = select('status');
    const opened = await press(select_, 'ArrowDown');
    expect(opened.defaultPrevented).toBeTrue();
    const list = panel()!.querySelector('[role="listbox"]')!;
    await press(list, 'ArrowDown');
    expect(list.getAttribute('aria-activedescendant')).toBe(panelOptions()[1].id);
    await press(list, 'ArrowDown');
    expect(list.getAttribute('aria-activedescendant')).toBe(panelOptions()[3].id);
    await press(list, 'Escape');
    expect(panel()).toBeNull();
    expect(host.status).toBe('');
    expect(document.activeElement).toBe(select_);
    await press(select_, 'Enter');
    await press(panel()!.querySelector('[role="listbox"]')!, 'c');
    await press(panel()!.querySelector('[role="listbox"]')!, 'Enter');
    expect(host.status).toBe(host.objectC);
  });

  it('una lista larga ofrece búsqueda accesible que no ensucia el formulario', async () => {
    await mouseDown(select('many'));
    const search = panel()!.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(document.activeElement).toBe(search);
    expect(search.getAttribute('aria-controls')).toBe(panel()!.querySelector('[role="listbox"]')!.id);
    let leaked = 0;
    const leak = (): void => { leaked += 1; };
    document.addEventListener('input', leak);
    search.value = 'bRl';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    document.removeEventListener('input', leak);
    expect(leaked).toBe(0);
    expect(panelOptions().map((o) => o.textContent?.trim())).toEqual(['BRL']);
    await press(search, 'Enter');
    expect(host.currency).toBe('BRL');
    search.value = '';
  });

  it('dentro de un modal vive en el modal y Escape no lo cierra', async () => {
    host.showDialog.set(true);
    await settle();
    const dialog = root().querySelector('[role="dialog"]')!;
    await mouseDown(select('inner'));
    expect(dialog.contains(panel())).toBeTrue();
    await press(panel()!.querySelector('[role="listbox"]')!, 'Escape');
    expect(panel()).toBeNull();
    expect(host.showDialog()).toBeTrue();
  });

  it('en un diálogo, «Hoy» escribe la fecha aunque Safari pase el foco al diálogo', async () => {
    host.showDialog.set(true);
    await settle();
    const dialog = root().querySelector<HTMLElement>('[role="dialog"]')!;
    const when = root().querySelector<HTMLInputElement>('input[name="when"]')!;
    when.focus();
    await press(when, 'ArrowDown', { altKey: true });
    expect(calendar()).not.toBeNull();
    // Safari no enfoca el botón pulsado: el foco va al diálogo que contiene el panel.
    dialog.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await settle();
    expect(calendar()).not.toBeNull();
    Array.from(calendar()!.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Hoy')!.click();
    await settle();
    expect(calendar()).toBeNull();
    expect(host.when).toBe(browserToday());

    // Enfocar algo que no contiene el panel sí lo cierra.
    await press(when, 'ArrowDown', { altKey: true });
    expect(calendar()).not.toBeNull();
    root().querySelector<HTMLElement>('#next')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await settle();
    expect(calendar()).toBeNull();
  });

  it('un clic fuera cierra sin cambiar el valor; retirar el select también', async () => {
    await mouseDown(select('status'));
    await mouseDown(root().querySelector('#next')!);
    expect(panel()).toBeNull();
    expect(host.status).toBe('');

    host.showDialog.set(true);
    await settle();
    await mouseDown(select('inner'));
    expect(panel()).not.toBeNull();
    host.showDialog.set(false);
    await settle();
    await new Promise((resolve) => setTimeout(resolve));
    expect(document.querySelector('app-select-panel')).toBeNull();
  });

  it('el calendario respeta el rango, fija el valor del formulario y funciona con teclado', async () => {
    const input = dateInput();
    const away = await mouseDown(input, { clientX: input.getBoundingClientRect().left + 2 });
    expect(away.defaultPrevented).toBeFalse();
    expect(calendar()).toBeNull();

    await press(input, 'ArrowDown', { altKey: true });
    expect(calendar()).not.toBeNull();
    const focused = (): HTMLElement => document.activeElement as HTMLElement;
    expect(focused().getAttribute('data-date')).toBe('2026-03-10');
    expect(calendar()!.querySelector<HTMLButtonElement>('[data-date="2026-03-04"]')!.disabled).toBeTrue();
    expect(calendar()!.querySelector<HTMLButtonElement>('[data-date="2026-03-21"]')!.disabled).toBeTrue();
    expect(Array.from(calendar()!.querySelectorAll('button')).find((b) => b.textContent === 'Limpiar')!.hidden).toBeTrue();

    await press(focused(), 'ArrowRight');
    await settle();
    expect(focused().getAttribute('data-date')).toBe('2026-03-11');
    focused().click();
    await settle();
    expect(host.from).toBe('2026-03-11');
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('nombra el panel con el texto de la etiqueta, sin las opciones', () => {
    expect(controlAccessibleName(select('status'))).toBe('Estado obligatorio');
    expect(controlAccessibleName(select('many'))).toBe('Moneda');
    expect(readSelectOptions(select('status')).length).toBe(4);
    expect(applySelectIndex(select('many'), select('many').selectedIndex)).toBeFalse();
  });

  const click = async (element: Element, init: MouseEventInit = {}): Promise<MouseEvent> => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    element.dispatchEvent(event);
    await settle();
    return event;
  };

  it('un clic en el texto de la fecha abre el calendario sin quitar el foco para escribir', async () => {
    const input = dateInput();
    input.focus();
    const x = input.getBoundingClientRect().left + 2;
    const down = await mouseDown(input, { clientX: x });
    expect(down.defaultPrevented).toBeFalse();
    await click(input, { clientX: x });
    expect(calendar()).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(calendar()!.getAttribute('role')).toBe('dialog');
    expect(calendar()!.textContent).toContain('Seleccionada: 10/03/2026');

    // Escribir a mano mueve el calendario y lo seleccionado, sin cerrarlo.
    input.value = '2026-03-18';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(host.from).toBe('2026-03-18');
    expect(calendar()!.querySelector('.day.selected')?.getAttribute('data-date')).toBe('2026-03-18');
    expect(calendar()!.textContent).toContain('Seleccionada: 18/03/2026');

    // Otro clic en el campo no lo cierra; Alt+↓ entra en los días; Escape vuelve al campo.
    await mouseDown(input, { clientX: x });
    await click(input, { clientX: x });
    expect(calendar()).not.toBeNull();
    await press(input, 'ArrowDown', { altKey: true });
    expect((document.activeElement as HTMLElement).getAttribute('data-date')).toBe('2026-03-18');
    await press(document.activeElement!, 'Escape');
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('Escape en el campo cierra solo el calendario y salir con Tab lo cierra', async () => {
    const input = dateInput();
    input.focus();
    await click(input, { clientX: input.getBoundingClientRect().left + 2 });
    const escape = await press(input, 'Escape');
    expect(escape.defaultPrevented).toBeTrue();
    expect(calendar()).toBeNull();
    await click(input, { clientX: input.getBoundingClientRect().left + 2 });
    expect(calendar()).not.toBeNull();
    root().querySelector<HTMLButtonElement>('#next')!.focus();
    await settle();
    expect(calendar()).toBeNull();
  });

  it('cerrar con el icono no vuelve a abrir con el clic que sigue', async () => {
    const input = dateInput();
    const icon = { clientX: input.getBoundingClientRect().right - 8 };
    await mouseDown(input, icon);
    expect(calendar()).not.toBeNull();
    await click(input, icon);
    expect(calendar()).not.toBeNull();
    await mouseDown(input, icon);
    await click(input, icon);
    expect(calendar()).toBeNull();
  });

  it('Desde/Hasta: reconoce el rango y lo resalta sin añadir restricciones', async () => {
    const to = root().querySelector<HTMLInputElement>('input[name="to"]')!;
    expect(dateRangeRole(dateInput())).toBe('start');
    expect(dateRangeRole(to)).toBe('end');
    expect(dateRangePartner(to)?.partner).toBe(dateInput());
    expect(dateRangePartner(dateInput())?.partner).toBe(to);
    await press(to, 'ArrowDown', { altKey: true });
    const days = (selector: string) => Array.from(calendar()!.querySelectorAll(selector)).map((d) => d.getAttribute('data-date'));
    expect(days('.day.in-range')).toEqual(['2026-03-11', '2026-03-12', '2026-03-13', '2026-03-14']);
    expect(days('.day.range-edge')).toEqual(['2026-03-10']);
    // Hasta no tiene min: días anteriores al Desde siguen disponibles.
    expect(calendar()!.querySelector<HTMLButtonElement>('[data-date="2026-03-02"]')!.disabled).toBeFalse();
  });

  it('cambia de año con los botones y conserva el día de la cadena, sin husos horarios', async () => {
    const to = root().querySelector<HTMLInputElement>('input[name="to"]')!;
    await press(to, 'ArrowDown', { altKey: true });
    calendar()!.querySelector<HTMLButtonElement>('[aria-label="Año siguiente"]')!.click();
    await settle();
    expect(calendar()!.querySelector<HTMLInputElement>('.year')!.value).toBe('2027');
    calendar()!.querySelector<HTMLButtonElement>('[data-date="2027-03-15"]')!.click();
    await settle();
    expect(host.to).toBe('2027-03-15');
    expect(displayDate('2024-02-29')).toBe('29/02/2024');
    expect(displayDate('2024-02-30')).toBe('');
    expect(addMonths('2024-02-29', 12)).toBe('2025-02-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

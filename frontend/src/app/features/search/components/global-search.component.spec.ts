import { SessionService } from '../../../core/session.service';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { Router } from '@angular/router';
import { delay, of } from 'rxjs';
import { SearchApiService } from '../data-access/search-api.service';
import type { GlobalSearchResponse } from '../models/search.models';
import { GlobalSearchComponent } from './global-search.component';

describe('GlobalSearchComponent', () => {
  const response: GlobalSearchResponse = {
    query: 'ana',
    page: 1,
    limit: 5,
    groups: [{
      type: 'CLIENT',
      label: 'Clientes',
      total: 1,
      hasMore: false,
      items: [{
        id: 'client-1',
        type: 'CLIENT',
        title: 'Ana Martínez',
        subtitle: '001-0000000-1',
        url: '/clientes/client-1',
        actions: [
          { code: 'NEW_LOAN', label: 'Nuevo préstamo', url: '/prestamos?clientId=client-1' },
          { code: 'PORTFOLIO', label: 'Ver cartera', url: '/clientes/client-1' }
        ]
      }]
    }, {
      type: 'PAYMENT',
      label: 'Recibos',
      total: 1,
      hasMore: false,
      items: [{
        id: 'payment-1',
        type: 'PAYMENT',
        title: 'REC-0004028',
        subtitle: 'Ana Martínez · DOP 5000.00',
        kind: 'Recibo',
        status: 'CONFIRMED',
        url: '/pagos?search=REC-0004028',
        actions: [{ code: 'VIEW_RECEIPT', label: 'Ver recibo', url: '/pagos?search=REC-0004028' }]
      }]
    }]
  };
  let globalSearch: jasmine.Spy;
  let navigateByUrl: jasmine.Spy;

  beforeEach(async () => {
    globalSearch = jasmine.createSpy('globalSearch').and.returnValue(of(response));
    navigateByUrl = jasmine.createSpy('navigateByUrl').and.resolveTo(true);
    await TestBed.configureTestingModule({
      imports: [GlobalSearchComponent],
      providers: [
        { provide: SearchApiService, useValue: { globalSearch } },
        { provide: SessionService, useValue: { hasPermission: () => false } },
        { provide: Router, useValue: { navigateByUrl } }
      ]
    }).compileComponents();
  });

  it('usa atributos neutrales y seguros para gestores de contraseñas', () => {
    const fixture = TestBed.createComponent(GlobalSearchComponent);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;

    expect(input.type).toBe('search');
    expect(input.id).toBe('global-search');
    expect(input.name).toBe('global-search');
    expect(input.autocomplete).toBe('off');
    expect(input.getAttribute('autocapitalize')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
    expect(input.getAttribute('inputmode')).toBe('search');
    expect(input.getAttribute('role')).toBe('searchbox');
    expect(input.hasAttribute('data-1p-ignore')).toBeTrue();
    expect(input.getAttribute('data-lpignore')).toBe('true');
    expect(input.getAttribute('data-bwignore')).toBe('true');
  });

  it('aplica debounce y no consulta con menos de dos caracteres', fakeAsync(() => {
    const fixture = TestBed.createComponent(GlobalSearchComponent);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;

    input.value = 'a';
    input.dispatchEvent(new Event('input'));
    tick(300);
    expect(globalSearch).not.toHaveBeenCalled();

    input.value = '  ana  ';
    input.dispatchEvent(new Event('input'));
    tick(300);
    expect(globalSearch).toHaveBeenCalledOnceWith('ana');
    expect(fixture.componentInstance.flatResults.length).toBe(2);
  }));

  it('abre el recurso seleccionado con su URL autorizada', () => {
    const fixture = TestBed.createComponent(GlobalSearchComponent);
    fixture.componentInstance.response = response;

    fixture.componentInstance.onKeydown(new KeyboardEvent('keydown', { key: 'Enter' }));

    expect(navigateByUrl).toHaveBeenCalledOnceWith('/clientes/client-1');
  });

  it('una consulta nueva cancela la anterior: solo llega la última respuesta', fakeAsync(() => {
    const late = { ...response, query: 'ana', groups: [] };
    const early = { ...response, query: 'an' };
    globalSearch.and.callFake((q: string) => q === 'an' ? of(early).pipe(delay(500)) : of(late).pipe(delay(50)));
    const fixture = TestBed.createComponent(GlobalSearchComponent);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.value = 'an';
    input.dispatchEvent(new Event('input'));
    tick(300);
    input.value = 'ana';
    input.dispatchEvent(new Event('input'));
    tick(300);
    tick(600);
    expect(fixture.componentInstance.response?.query).toBe('ana');
    expect(globalSearch).toHaveBeenCalledTimes(2);
  }));

  it('agrupa resultados y muestra las acciones que mandó el servidor', fakeAsync(() => {
    const fixture = TestBed.createComponent(GlobalSearchComponent);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.value = 'ana';
    input.dispatchEvent(new Event('input'));
    tick(300);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Clientes');
    expect(text).toContain('Recibos');
    expect(text).toContain('Nuevo préstamo');
    expect(text).toContain('Ver cartera');
    expect(text).toContain('Ver recibo');
    expect(text).toContain('Recibo ·');
    expect(fixture.nativeElement.querySelectorAll('[role="option"]').length).toBe(2);
  }));

  it('teclado: flechas recorren resultados y acciones, Enter ejecuta lo elegido', () => {
    const fixture = TestBed.createComponent(GlobalSearchComponent);
    fixture.componentInstance.response = response;
    const component = fixture.componentInstance;

    component.onKeydown(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(component.activeIndex).toBe(1);
    component.onKeydown(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    expect(component.activeIndex).toBe(0);
    // Hacia la acción y Enter la ejecuta.
    component.onKeydown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(component.actionIndex).toBe(0);
    component.onKeydown(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(navigateByUrl).toHaveBeenCalledOnceWith('/prestamos?clientId=client-1');
    // Cambiar de resultado vuelve al propio resultado, no a una acción.
    navigateByUrl.calls.reset();
    component.response = response;
    component.onKeydown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    component.onKeydown(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(component.actionIndex).toBe(-1);
    component.onKeydown(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(navigateByUrl).toHaveBeenCalledOnceWith('/pagos?search=REC-0004028');
  });

  it('Ctrl/Cmd+K abre y enfoca; Escape cierra; solo se navega a rutas internas', () => {
    const fixture = TestBed.createComponent(GlobalSearchComponent);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.open).toBeTrue();
    expect(document.activeElement).toBe(input);
    fixture.componentInstance.closeOnEscape();
    expect(fixture.componentInstance.open).toBeFalse();
    fixture.componentInstance.go('https://evil.example');
    expect(navigateByUrl).not.toHaveBeenCalled();
  });

  it('en el teléfono los resultados ocupan la pantalla y las acciones son pulsables', fakeAsync(() => {
    const fixture = TestBed.createComponent(GlobalSearchComponent);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.value = 'ana';
    input.dispatchEvent(new Event('input'));
    tick(300);
    fixture.detectChanges();
    const results = fixture.nativeElement.querySelector('.search-results') as HTMLElement;
    const position = getComputedStyle(results).position;
    // Escritorio: desplegable; teléfono (≤520px): fijo bajo la barra.
    expect(['absolute', 'fixed']).toContain(position);
    if (window.innerWidth <= 520) expect(position).toBe('fixed');
    const action = fixture.nativeElement.querySelector('.search-actions .button') as HTMLElement;
    expect(action.getBoundingClientRect().height).toBeGreaterThanOrEqual(30);
  }));
});

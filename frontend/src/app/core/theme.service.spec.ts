import { TestBed } from '@angular/core/testing';
import { ThemeService } from './theme.service';

describe('ThemeService', () => {
  let servicio: ThemeService;

  beforeEach(() => {
    localStorage.removeItem('algocredito.theme');
    document.documentElement.removeAttribute('data-theme');
    TestBed.configureTestingModule({});
    servicio = TestBed.inject(ThemeService);
  });

  afterEach(() => {
    localStorage.removeItem('algocredito.theme');
    document.documentElement.removeAttribute('data-theme');
  });

  it('sin elección previa sigue al sistema y no marca el atributo', () => {
    servicio.initialize();
    expect(servicio.preference()).toBe('system');
    /*
     * Sin atributo la hoja de estilos puede seguir usando
     * `prefers-color-scheme`. Marcarlo aquí taparía esa media query y dejaría
     * a quien no ha elegido nada clavado en un tema.
     */
    expect(document.documentElement.hasAttribute('data-theme')).toBeFalse();
  });

  it('una elección explícita marca el atributo y se recuerda', () => {
    servicio.initialize();
    servicio.set('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem('algocredito.theme')).toBe('dark');
    expect(servicio.resolved()).toBe('dark');
  });

  it('volver a «como el sistema» borra la elección, no la invierte', () => {
    servicio.initialize();
    servicio.set('light');
    servicio.set('system');
    expect(localStorage.getItem('algocredito.theme')).toBeNull();
    expect(document.documentElement.hasAttribute('data-theme')).toBeFalse();
  });

  it('la elección guardada se respeta al arrancar', () => {
    localStorage.setItem('algocredito.theme', 'dark');
    servicio.initialize();
    expect(servicio.preference()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('un valor corrupto en el almacenamiento no rompe el arranque', () => {
    localStorage.setItem('algocredito.theme', 'fucsia');
    servicio.initialize();
    expect(servicio.preference()).toBe('system');
  });

  it('alternar parte de lo que se ve, no de la preferencia guardada', () => {
    servicio.initialize();
    const visible = servicio.resolved();
    servicio.toggle();
    expect(servicio.resolved()).toBe(visible === 'dark' ? 'light' : 'dark');
    servicio.toggle();
    expect(servicio.resolved()).toBe(visible);
  });
});

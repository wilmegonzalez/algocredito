import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { convertToParamMap } from '@angular/router';
import { PortfolioAgingPage } from './portfolio-aging.page';

/*
 * La sección vive en la URL, no en un estado suelto del componente.
 *
 * Es lo que hace que un enlace compartido abra lo que quien lo mandó estaba
 * mirando, y que el botón «atrás» del navegador vuelva a la sección anterior
 * en vez de salirse de la pantalla.
 */
describe('PortfolioAgingPage · secciones', () => {
  let parametros: ReturnType<typeof convertToParamMap>;

  function crear() {
    parametros = convertToParamMap({});
    TestBed.configureTestingModule({
      imports: [PortfolioAgingPage],
      providers: [
        provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { queryParamMap: of(parametros), snapshot: { queryParamMap: parametros } }
        }
      ]
    });
    return TestBed.createComponent(PortfolioAgingPage).componentInstance;
  }

  it('las tres secciones existen y describen qué contienen', () => {
    const pagina = crear();
    expect(pagina.sections.map((s) => s.id))
      .toEqual(['distribucion', 'prestamos', 'evolucion']);
    for (const seccion of pagina.sections) {
      expect(seccion.description.length)
        .withContext(`${seccion.id} sin descripción`).toBeGreaterThan(10);
    }
  });

  it('arranca en distribución', () => {
    expect(crear().activeSection).toBe('distribucion');
  });

  it('cambiar de sección la lleva a la URL', () => {
    const pagina = crear();
    const router = TestBed.inject(Router);
    const navegar = spyOn(router, 'navigate').and.resolveTo(true);
    pagina.selectSection('evolucion');
    expect(pagina.activeSection).toBe('evolucion');
    expect(navegar.calls.mostRecent().args[1]?.queryParams)
      .toEqual({ vista: 'evolucion' });
  });

  it('la sección por defecto no ensucia la URL', () => {
    const pagina = crear();
    const router = TestBed.inject(Router);
    const navegar = spyOn(router, 'navigate').and.resolveTo(true);
    pagina.selectSection('distribucion');
    // `null` borra el parámetro en vez de dejar `?vista=distribucion`.
    expect(navegar.calls.mostRecent().args[1]?.queryParams).toEqual({ vista: null });
  });

  it('una sección inventada no rompe la pantalla', () => {
    const pagina = crear();
    const router = TestBed.inject(Router);
    const navegar = spyOn(router, 'navigate').and.resolveTo(true);
    pagina.selectSection('inexistente' as never);
    expect(pagina.activeSection).toBe('distribucion');
    expect(navegar).not.toHaveBeenCalled();
  });
});

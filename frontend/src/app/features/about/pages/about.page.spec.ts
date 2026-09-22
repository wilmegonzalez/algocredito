import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { signal } from '@angular/core';
import { AboutPage } from './about.page';
import { BrandService, type PlatformAbout } from '../../../core/brand.service';
import { ToastService } from '../../../core/toast.service';

const CONFIGURADO: PlatformAbout = {
  vendor: { name: 'ALGOBACK2', url: 'https://algoback.example' },
  support: {
    helpCenterUrl: 'https://ayuda.algoback.example',
    contactEmail: 'soporte@algoback.example',
    issueUrl: 'https://soporte.algoback.example/casos'
  },
  legal: {
    privacyUrl: 'https://www.google.com/',
    termsUrl: 'https://www.google.com/',
    cookiesUrl: 'https://algoback.example/cookies',
    thirdPartyLicensesUrl: 'https://algocredito.example/licencias'
  },
  runtime: { apiVersion: '1.1.1', build: '1.1.1', environment: 'production' }
};

async function montar(about: PlatformAbout | null = CONFIGURADO) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [AboutPage],
    providers: [
      {
        provide: BrandService,
        useValue: {
          appName: signal('AlgoCredito'),
          platformAbout: signal(about)
        }
      },
      { provide: ToastService, useValue: { success: () => {}, error: () => {} } }
    ]
  });
  const fixture = TestBed.createComponent(AboutPage);
  fixture.detectChanges();
  return fixture;
}

function texto(fixture: ComponentFixture<AboutPage>): string {
  return ((fixture.nativeElement as HTMLElement).textContent ?? '')
    .replace(/\s+/g, ' ');
}

describe('acerca de', () => {
  it('presenta el producto con su versión, sin escribirla en la vista', async () => {
    const fixture = await montar();
    const contenido = texto(fixture);
    expect(contenido).toContain('Acerca de AlgoCredito');
    expect(contenido).toContain('Plataforma de gestión de créditos y préstamos');
    expect(contenido).toContain('Desarrollado por ALGOBACK');
    // La versión sale de la respuesta del servidor, no de una constante.
    expect(fixture.componentInstance.productVersion()).toBe('1.1.1');
  });

  /*
   * El nombre del producto es de marca blanca: la misma compilación se instala
   * con nombres distintos y esta pantalla es la que más veces lo repite.
   */
  it('usa el nombre configurado, no uno escrito a mano', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [AboutPage],
      providers: [
        {
          provide: BrandService,
          useValue: {
            appName: signal('Créditos del Este'),
            platformAbout: signal(CONFIGURADO)
          }
        },
        { provide: ToastService, useValue: { success: () => {}, error: () => {} } }
      ]
    });
    const fixture = TestBed.createComponent(AboutPage);
    fixture.detectChanges();
    const contenido = texto(fixture);
    expect(contenido).toContain('Acerca de Créditos del Este');
    expect(contenido).toContain('Créditos del Este es una plataforma desarrollada por ALGOBACK');
  });

  it('los enlaces externos se abren sin ceder el control de la pestaña', async () => {
    const fixture = await montar();
    const externos = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')];
    expect(externos.length).toBeGreaterThan(0);
    for (const enlace of externos) {
      // Sin `noopener`, la página de destino puede manipular la nuestra.
      expect(enlace.rel).toContain('noopener');
      expect(enlace.rel).toContain('noreferrer');
    }
    // El correo no abre pestaña: lo atiende el cliente de correo.
    const correo = (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLAnchorElement>('a[href^="mailto:"]');
    expect(correo?.getAttribute('target')).toBeNull();
  });

  it('sin configuración no enseña enlaces rotos', async () => {
    const fixture = await montar(null);
    const contenido = texto(fixture);
    expect(contenido).toContain('todavía no están configurados');
    expect((fixture.nativeElement as HTMLElement)
      .querySelectorAll('.link-list a').length).toBe(0);
    // Y la pantalla sigue siendo útil: la versión del cliente está.
    expect(contenido).toContain('Versión del cliente');
  });

  it('el año del pie de página sale del reloj', async () => {
    const fixture = await montar();
    expect(texto(fixture)).toContain(`© ${new Date().getFullYear()} ALGOBACK`);
    expect(texto(fixture))
      .toContain('AlgoCredito es desarrollado y mantenido por ALGOBACK');
  });

  it('copia para soporte solo versiones y entorno', async () => {
    const fixture = await montar();
    let copiado = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (texto: string) => { copiado = texto; } }
    });
    await fixture.componentInstance.copyForSupport();
    expect(copiado).toContain('Versión del API: 1.1.1');
    expect(copiado.toLowerCase()).not.toContain('token');
    expect(copiado.toLowerCase()).not.toContain('localhost');
  });

  it('no ofrece guardar: aquí no hay nada que guardar', async () => {
    const fixture = await montar();
    expect(texto(fixture)).not.toContain('Guardar cambios');
  });
});

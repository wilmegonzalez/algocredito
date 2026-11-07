import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, type Routes } from '@angular/router';
import { routes } from '../app.routes';
import { SessionService } from './session.service';

@Component({ standalone: true, template: '' })
class Vacia {}

/** La tabla real de rutas, con sus guardas, sin descargar las pantallas. */
const sinPantallas = (table: Routes): Routes => table.map(({ loadComponent, canDeactivate, children, ...route }) => ({
  ...route,
  ...(loadComponent ? { component: Vacia } : {}),
  ...(children ? { children: sinPantallas(children) } : {})
}));

/** Corta un bucle de redirección: sin esto colgaría el navegador de pruebas en lugar de fallar. */
const TOPE_DE_CONSULTAS = 500;

function montar(permissions: string[], options: { cash?: boolean; saas?: boolean } = {}) {
  let consultas = 0;
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideRouter(sinPantallas(routes)),
      {
        provide: SessionService,
        useValue: {
          isAuthenticated: () => true,
          cashModuleEnabled: () => options.cash ?? false,
          hasPermission: (permiso: string) => {
            consultas += 1;
            if (consultas > TOPE_DE_CONSULTAS) throw new Error('BUCLE_DE_REDIRECCION');
            return permissions.includes('*') || permissions.includes(permiso);
          },
          session: () => ({ requiresPasswordChange: false, deployment: { subscriptionsEnabled: options.saas ?? true } })
        }
      }
    ]
  });
  return TestBed.inject(Router);
}

async function destino(router: Router, url: string): Promise<string> {
  await router.navigateByUrl(url);
  return router.url.split('?')[0]!;
}

describe('destino de entrada según permisos', () => {
  const casos: Array<[string, string[], string, { cash?: boolean }?]> = [
    ['resumen', ['dashboard.view'], '/inicio'],
    ['solo Contabilidad', ['accounting.view'], '/contabilidad'],
    ['solo Clientes', ['clients.view'], '/clientes'],
    ['solo Pagos', ['payments.view'], '/pagos'],
    ['solo Caja con el módulo activo', ['cash.view'], '/caja', { cash: true }],
    ['solo Caja con el módulo apagado', ['cash.view'], '/perfil', { cash: false }],
    ['varios módulos: el primero del menú', ['accounting.view', 'loans.view'], '/prestamos'],
    ['ningún permiso', [], '/perfil']
  ];

  for (const [nombre, permisos, esperado, opciones] of casos) {
    it(`${nombre}: entra a ${esperado} sin bucle`, async () => {
      expect(await destino(montar(permisos, opciones), '/')).toBe(esperado);
    });
  }

  it('ninguna dirección cuelga la pestaña, sea cual sea el permiso', async () => {
    const direcciones = ['/', '/inicio', '/contabilidad', '/caja', '/pagos', '/suscripcion', '/usuarios', '/documentos', '/configuracion/cuentas', '/no-existe'];
    for (const permisos of [[], ['accounting.view'], ['cash.view'], ['audit.view'], ['subscription.view'], ['dashboard.view']]) {
      for (const direccion of direcciones) {
        const final = await destino(montar(permisos, { saas: false }), direccion);
        expect(final).withContext(`${permisos.join()} en ${direccion}`).toBeTruthy();
      }
    }
  });

  it('quien tiene el permiso sigue entrando a la dirección que pidió', async () => {
    expect(await destino(montar(['accounting.view']), '/contabilidad')).toBe('/contabilidad');
    expect(await destino(montar(['*']), '/usuarios')).toBe('/usuarios');
  });

  it('sin permiso para la dirección pedida va a su destino, no a /inicio', async () => {
    expect(await destino(montar(['accounting.view']), '/usuarios')).toBe('/contabilidad');
    expect(await destino(montar(['dashboard.view', 'accounting.view']), '/usuarios')).toBe('/inicio');
  });
});

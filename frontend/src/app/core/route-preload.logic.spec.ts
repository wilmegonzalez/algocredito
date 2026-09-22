import { PRELOADED_ROUTES, shouldPreload } from './route-preload.logic';

const everything = () => true;
const nothing = () => false;

describe('route-preload.logic', () => {
  it('no precarga nada sin sesión', () => {
    for (const route of PRELOADED_ROUTES) {
      expect(
        shouldPreload({
          path: route.path,
          authenticated: false,
          hasPermission: everything
        })
      ).toBeFalse();
    }
  });

  it('precarga las pantallas del trabajo diario con sesión y permiso', () => {
    for (const route of PRELOADED_ROUTES) {
      expect(
        shouldPreload({
          path: route.path,
          authenticated: true,
          hasPermission: (permission) => permission === route.permission
        })
      ).toBeTrue();
    }
  });

  it('no precarga lo que la persona no puede abrir', () => {
    expect(
      shouldPreload({
        path: 'pagos',
        authenticated: true,
        hasPermission: nothing
      })
    ).toBeFalse();
  });

  it('deja fuera cualquier pantalla no listada', () => {
    expect(
      shouldPreload({
        path: 'contabilidad',
        authenticated: true,
        hasPermission: everything
      })
    ).toBeFalse();
    expect(
      shouldPreload({
        path: undefined,
        authenticated: true,
        hasPermission: everything
      })
    ).toBeFalse();
  });

  it('mantiene la lista corta: precargarlo todo anula la carga diferida', () => {
    expect(PRELOADED_ROUTES.length).toBeLessThanOrEqual(6);
  });
});

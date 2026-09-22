/**
 * Prefetch selectivo de pantallas.
 *
 * Las rutas se cargan bajo demanda, así que la primera visita a cada
 * pantalla paga la descarga de su bloque. Precargar en segundo plano las
 * pocas pantallas que de verdad se abren a diario elimina esa espera sin
 * arrastrar toda la aplicación por la red.
 *
 * Dos reglas que este módulo hace explícitas:
 *
 *   1. **Nada se precarga sin sesión.** Antes de entrar no se sabe qué
 *      permisos hay, y descargar pantallas de administración a quien no las
 *      tendrá es gasto puro.
 *   2. **Solo lo que la persona puede abrir.** Precargar una pantalla que su
 *      guardia va a rechazar no ahorra nada.
 */

/**
 * Pantallas del trabajo diario.
 *
 * Es una lista corta a propósito. Precargarlo todo devuelve el problema que
 * la carga bajo demanda vino a resolver.
 */
export const PRELOADED_ROUTES: readonly { path: string; permission: string }[] =
  [
    { path: 'inicio', permission: 'dashboard.view' },
    { path: 'clientes', permission: 'clients.view' },
    { path: 'prestamos', permission: 'loans.view' },
    { path: 'pagos', permission: 'payments.view' }
  ];

export function shouldPreload(input: {
  path: string | undefined;
  authenticated: boolean;
  hasPermission: (permission: string) => boolean;
}): boolean {
  if (!input.authenticated || !input.path) return false;
  const entry = PRELOADED_ROUTES.find((route) => route.path === input.path);
  if (!entry) return false;
  return input.hasPermission(entry.permission);
}

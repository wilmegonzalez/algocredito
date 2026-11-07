/**
 * A dónde entra una persona según lo que puede abrir.
 *
 * Un rol personalizado puede no incluir `dashboard.view`. Las guardas no pueden
 * mandarlo a `/inicio` sin más: esa ruta lo rechazaría y lo devolvería a sí misma
 * en un bucle que cuelga la pestaña. Cada entrada usa el permiso de la guarda de
 * su ruta, en el orden del menú. `/perfil` no exige permiso: siempre se puede abrir.
 */
const LANDING_ROUTES: readonly { path: string; permission: string; cash?: true }[] = [
  { path: '/inicio', permission: 'dashboard.view' },
  { path: '/clientes', permission: 'clients.view' },
  { path: '/cuentas', permission: 'accounts.view' },
  { path: '/prestamos', permission: 'loans.view' },
  { path: '/pagos', permission: 'payments.view' },
  { path: '/cobranza', permission: 'collections.view' },
  { path: '/caja', permission: 'cash.view', cash: true },
  { path: '/contabilidad', permission: 'accounting.view' },
  { path: '/reportes', permission: 'reports.view' },
  { path: '/empleados', permission: 'employees.view' },
  { path: '/usuarios', permission: 'team.view' },
  { path: '/auditoria', permission: 'audit.view' }
];

export function landingPath(session: {
  hasPermission(permission: string): boolean;
  cashModuleEnabled(): boolean;
}): string {
  return LANDING_ROUTES.find((route) =>
    session.hasPermission(route.permission) && (!route.cash || session.cashModuleEnabled())
  )?.path ?? '/perfil';
}

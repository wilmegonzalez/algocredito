import { WORK_NAVIGATION, branchChangeMessage, workItemMatches } from './work-navigation';

describe('menú por función', () => {
  it('cada función tiene su menú del día con Inicio y Mis tareas en los extremos', () => {
    expect(WORK_NAVIGATION.CASHIER.map((item) => item.label)).toEqual(['Inicio', 'Caja', 'Cobros', 'Clientes', 'Recibos', 'Mis tareas']);
    expect(WORK_NAVIGATION.CASH_OFFICER.map((item) => item.label)).toEqual(['Inicio', 'Cajas', 'Bóveda', 'Traspasos', 'Aprobaciones', 'Cierres', 'Mis tareas']);
    expect(WORK_NAVIGATION.BUSINESS_OFFICER.map((item) => item.label)).toEqual(['Inicio', 'Mis clientes', 'Préstamos', 'Cartera', 'Promesas', 'Mis tareas']);
    expect(WORK_NAVIGATION.GENERAL).toEqual([]);
    // Todo enlace exige un permiso: la función organiza, el permiso decide.
    for (const items of Object.values(WORK_NAVIGATION)) {
      for (const item of items) expect(Boolean(item.permission || item.anyPermission)).toBeTrue();
    }
  });

  it('el enlace activo respeta la consulta: Bóveda no se enciende en Cajas ni al revés', () => {
    const cajas = { path: '/caja' };
    const boveda = { path: '/caja', query: { vista: 'cash' } };
    expect(workItemMatches(cajas, '/caja')).toBeTrue();
    expect(workItemMatches(cajas, '/caja?vista=cash')).toBeFalse();
    expect(workItemMatches(boveda, '/caja?vista=cash')).toBeTrue();
    expect(workItemMatches(boveda, '/caja?vista=cash&foco=traslados')).toBeTrue();
    expect(workItemMatches(boveda, '/caja?vista=sessions')).toBeFalse();
    // Un enlace profundo sigue reconociéndose dentro de su pantalla.
    expect(workItemMatches({ path: '/prestamos' }, '/prestamos/abc')).toBeTrue();
  });

  it('el cambio de sucursal se dice con nombres', () => {
    expect(branchChangeMessage('Sucursal Principal', 'Sucursal Norte')).toBe('Cambiaste de Sucursal Principal a Sucursal Norte.');
    expect(branchChangeMessage(null, 'Sucursal Norte')).toBe('Ahora ves Sucursal Norte.');
  });
});

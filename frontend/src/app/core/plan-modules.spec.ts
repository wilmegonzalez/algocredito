import {
  MODULO_POR_RUTA, NOMBRE_MODULO, moduloDeApiPath, moduloDeRuta
} from './plan-modules';

/*
 * El mapa de rutas a módulos es la mitad visible de lo que el backend aplica
 * en `plan-limits.service.ts`. Si las dos mitades se separan, el menú promete
 * una pantalla que el servidor rechaza, o pinta un candado sobre algo que sí
 * está incluido.
 */
describe('catálogo de módulos del plan', () => {
  it('cada ruta del mapa apunta a un módulo con nombre', () => {
    for (const [ruta, modulo] of Object.entries(MODULO_POR_RUTA)) {
      expect(NOMBRE_MODULO[modulo])
        .withContext(`${ruta} apunta a ${modulo}, que no tiene nombre`)
        .toBeDefined();
    }
  });

  it('cubre los seis módulos que el backend puede bloquear', () => {
    expect(Object.keys(NOMBRE_MODULO).sort()).toEqual([
      'accounting', 'cash', 'collections', 'employees', 'payroll', 'portfolio'
    ]);
    expect(new Set(Object.values(MODULO_POR_RUTA)).size).toBe(6);
  });

  it('resuelve la ruta exacta y también sus subrutas', () => {
    expect(moduloDeRuta('/cobranza')).toBe('collections');
    expect(moduloDeRuta('/cobranza/gestion/abc')).toBe('collections');
    expect(moduloDeRuta('/condonaciones')).toBe('collections');
    expect(moduloDeRuta('/metas-cobro')).toBe('collections');
    expect(moduloDeRuta('/gestion-cartera')).toBe('portfolio');
    expect(moduloDeRuta('/caja')).toBe('cash');
    expect(moduloDeRuta('/caja/sesiones/1')).toBe('cash');
  });

  it('ignora los parámetros de la URL', () => {
    expect(moduloDeRuta('/gestion-cartera?vista=segmentos')).toBe('portfolio');
    expect(moduloDeRuta('/cobranza#top')).toBe('collections');
  });

  it('clasifica las fronteras HTTP mutables de todos los módulos premium', () => {
    expect(moduloDeApiPath('/api/employees')).toBe('employees');
    expect(moduloDeApiPath('/api/payroll/periods/1/approval')).toBe('payroll');
    expect(moduloDeApiPath('/api/accounting/accounts')).toBe('accounting');
    expect(moduloDeApiPath('/api/loans/1/collections/late-fee-waivers')).toBe('collections');
    expect(moduloDeApiPath('/api/portfolio-management/segments')).toBe('portfolio');
    expect(moduloDeApiPath('/api/cash/sessions/1/close')).toBe('cash');
    expect(moduloDeApiPath('/api/clients')).toBeNull();
  });

  /*
   * El análisis de cartera es un reporte y va incluido desde el plan más
   * barato. Solo la GESTIÓN de cartera, que mueve carteras y reasigna
   * oficiales, pertenece a un módulo de pago.
   */
  it('no bloquea el núcleo ni las rutas que solo se le parecen', () => {
    for (const ruta of [
      '/clientes', '/prestamos', '/pagos', '/reportes', '/inicio',
      '/analisis-cartera', '/analisis-cartera?vista=distribucion',
      '/productos-prestamo', '/usuarios',
      '/cajaX', '/cobranzas', '/nominal', '/gestion-carteras'
    ]) {
      expect(moduloDeRuta(ruta))
        .withContext(`${ruta} no debía pertenecer a un módulo de pago`)
        .toBeNull();
    }
  });
});

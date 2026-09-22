import {
  legalEntries,
  supportEntries,
  supportReport,
  technicalFacts
} from './about.logic';

/*
 * Lo que más importa comprobar aquí no es lo que la pantalla enseña, sino lo
 * que no puede enseñar: la ficha técnica va en el primer mensaje de cualquier
 * caso de soporte y no puede arrastrar nada de la sesión ni del servidor.
 */

describe('acerca de: dominio', () => {
  it('solo enlaza los canales de soporte configurados', () => {
    expect(supportEntries({})).toEqual([]);
    const entradas = supportEntries({
      helpCenterUrl: 'https://ayuda.example.com',
      contactEmail: 'soporte@example.com'
    });
    expect(entradas.map((item) => item.label))
      .toEqual(['Centro de ayuda', 'Contactar soporte']);
    // El correo se abre con el cliente de correo, no en otra pestaña.
    expect(entradas[1].href).toBe('mailto:soporte@example.com');
    expect(entradas[1].external).toBeFalse();
    expect(entradas[0].external).toBeTrue();
  });

  /*
   * Privacidad y cookies son documentos del fabricante y no se duplican por
   * producto: dos copias del mismo texto acaban divergiendo y entonces ninguna
   * es la buena. La pantalla lo dice para que se sepa dónde reclamar.
   */
  it('dice de quién es cada documento legal', () => {
    const entradas = legalEntries({
      privacyUrl: 'https://algoback.example/privacidad',
      cookiesUrl: 'https://algoback.example/cookies',
      termsUrl: 'https://algoback.example/terminos',
      thirdPartyLicensesUrl: 'https://algocredito.example/licencias'
    }, 'ALGOBACK');
    expect(entradas.map((item) => item.label)).toEqual([
      'Política de privacidad', 'Política de cookies',
      'Términos de uso', 'Licencias de terceros'
    ]);
    expect(entradas[0].hint).toBe('Documento corporativo de ALGOBACK');
    expect(entradas[1].hint).toBe('Documento corporativo de ALGOBACK');
    // Las licencias sí son del producto: dependen de lo que este compila.
    expect(entradas[3].hint).toContain('código abierto');
    expect(entradas.every((item) => item.external)).toBeTrue();
  });

  it('sin documentos configurados no inventa enlaces', () => {
    expect(legalEntries({}, 'ALGOBACK')).toEqual([]);
    // Y un anexo suelto se enseña solo, sin romper el resto.
    const soloLicencias = legalEntries(
      { thirdPartyLicensesUrl: 'https://ejemplo.test/licencias' }, 'ALGOBACK'
    );
    expect(soloLicencias.length).toBe(1);
  });

  it('la ficha técnica lleva versiones y entorno, y nada más', () => {
    const hechos = technicalFacts({
      appName: 'AlgoCredito',
      frontendVersion: '1.1.1',
      runtime: { apiVersion: '1.1.1', build: '1.1.1', environment: 'production' }
    });
    expect(hechos.map((item) => item.label)).toEqual([
      'Versión de AlgoCredito', 'Versión del cliente',
      'Versión del API', 'Compilación', 'Entorno'
    ]);
    // El entorno se dice en palabras: «production» no es para quien lo lee.
    expect(hechos[4].value).toBe('Producción');
  });

  /*
   * Esta es la prueba que protege el requisito: el texto que se copia no puede
   * contener nada que identifique una sesión, una credencial ni un servidor.
   */
  it('lo que se copia para soporte no arrastra nada sensible', () => {
    const texto = supportReport(technicalFacts({
      appName: 'AlgoCredito',
      frontendVersion: '1.1.1',
      runtime: { apiVersion: '1.1.1', build: '1.1.1', environment: 'production' }
    }));
    for (const prohibido of [
      'token', 'jwt', 'session', 'sesión', 'secret', 'api key', 'apikey',
      'password', 'contraseña', 'postgres', 'postgresql://', 'localhost',
      '127.0.0.1', 'bearer', 'cookie', 'DATABASE_URL'
    ]) {
      expect(texto.toLowerCase()).not.toContain(prohibido.toLowerCase());
    }
    // Y sí lo que se necesita para atender el caso.
    expect(texto).toContain('Versión del API: 1.1.1');
    expect(texto).toContain('Entorno: Producción');
    expect(texto.split('\n').length).toBe(5);
  });

  it('sin respuesta del servidor se enseña al menos la versión del cliente', () => {
    const hechos = technicalFacts({ appName: 'AlgoCredito', frontendVersion: '1.1.1' });
    expect(hechos.map((item) => item.label))
      .toEqual(['Versión de AlgoCredito', 'Versión del cliente']);
    expect(hechos[0].value).toBe('1.1.1');
  });
});

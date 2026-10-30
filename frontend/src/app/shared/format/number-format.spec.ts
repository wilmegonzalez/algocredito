import {
  compactAmount,
  currencySymbol,
  money,
  moneyAmount,
  percent,
  quantity,
  roundMoney
} from './number-format';

/**
 * El formato numérico es un contrato, no una preferencia.
 *
 * El recibo que imprime el backend y la aplicación móvil ya escriben
 * `RD$ 9,025.83`. Si la web se desvía, la misma cifra se lee distinta según
 * dónde se mire, y quien cuadra una caja acaba dudando de cuál es la buena.
 * Estas pruebas fijan esa forma.
 */
describe('formato numérico', () => {
  it('reutiliza el formateador, sin guardar importes ni cambiar la precisión', () => {
    const formatter = spyOn(Intl, 'NumberFormat').and.callThrough();
    percent(12.345, 92);
    percent(98.765, 92);
    expect(formatter).toHaveBeenCalledTimes(1);
  });

  it('conserva Intl, errores y resultados al variar más precisiones que la caché', () => {
    for (let digits = 0; digits <= 50; digits++) {
      expect(percent(-1234.5678, digits)).toBe(new Intl.NumberFormat('en-US', {
        minimumFractionDigits: digits, maximumFractionDigits: digits
      }).format(-1234.5678) + '%');
    }
    expect(() => percent(1, -1)).toThrowError(RangeError);
    expect(() => quantity(1, -1)).toThrowError(RangeError);
  });
  describe('importes', () => {
    it('agrupa los miles con coma y separa los decimales con punto', () => {
      expect(money(1000, 'DOP')).toBe('RD$ 1,000.00');
      expect(money(10000, 'DOP')).toBe('RD$ 10,000.00');
      expect(money(1250000, 'DOP')).toBe('RD$ 1,250,000.00');
      expect(money(9025.83, 'DOP')).toBe('RD$ 9,025.83');
      expect(money(1250325.75, 'DOP')).toBe('RD$ 1,250,325.75');
    });

    // El fallo que motivó todo esto: con cero decimales, `9,025.83` salía en
    // pantalla como `9,026` mientras el recibo del mismo pago decía `9,025.83`.
    it('nunca esconde los centavos redondeando', () => {
      expect(money(9025.83, 'DOP')).not.toBe('RD$ 9,026');
      expect(money(1250325.75, 'DOP')).not.toBe('RD$ 1,250,326');
      expect(money(1000.5, 'DOP')).toBe('RD$ 1,000.50');
    });

    // La convención la fija el producto. Un navegador en español de España
    // escribiría `9.025,83` y cambiaría el significado del número.
    it('no usa nunca el punto para los miles ni la coma para los decimales', () => {
      for (const escrito of [money(1250325.75, 'DOP'), moneyAmount(1250325.75)]) {
        expect(escrito).not.toContain('9.025,83');
        expect(escrito).toContain(',250,');
        expect(escrito.endsWith('.75')).toBe(true);
      }
    });

    it('escribe los importes en cero con sus dos decimales', () => {
      expect(money(0, 'DOP')).toBe('RD$ 0.00');
      expect(money(null, 'DOP')).toBe('RD$ 0.00');
      expect(money(undefined, 'DOP')).toBe('RD$ 0.00');
    });

    it('usa el símbolo que conoce la gente, con espacio', () => {
      expect(currencySymbol('DOP')).toBe('RD$');
      expect(currencySymbol('USD')).toBe('US$');
      expect(currencySymbol('EUR')).toBe('€');
      // Una moneda que nadie previó se escribe con su código antes que con
      // un símbolo inventado.
      expect(currencySymbol('CAD')).toBe('CAD');
      expect(money(5, 'CAD')).toBe('CAD 5.00');
      expect(money(5, 'DOP').startsWith('RD$ ')).toBe(true);
    });

    it('separa el importe de la moneda cuando la columna ya la dice', () => {
      expect(moneyAmount(1250325.75)).toBe('1,250,325.75');
      expect(moneyAmount(0)).toBe('0.00');
    });

    // Un texto vacío o un `NaN` colado no puede escribir «NaN» en una pantalla
    // de dinero: quien lo vea creerá que la cifra se perdió.
    it('no escribe NaN cuando llega algo que no es número', () => {
      expect(money(Number('x'), 'DOP')).toBe('RD$ 0.00');
      expect(moneyAmount(Infinity)).toBe('0.00');
    });
  });

  describe('cantidades', () => {
    it('agrupa los miles sin añadir centavos', () => {
      expect(quantity(1000)).toBe('1,000');
      expect(quantity(1250000)).toBe('1,250,000');
      expect(quantity(3)).toBe('3');
    });

    it('admite decimales solo cuando se piden', () => {
      expect(quantity(2.5)).toBe('3');
      expect(quantity(2.5, 2)).toBe('2.5');
    });
  });

  describe('porcentajes', () => {
    // Las tasas se guardan y viajan en unidades de porcentaje —la base tiene
    // `CHECK (annual_interest_rate <= 500)` y el cálculo divide entre cien—,
    // así que multiplicar aquí convertiría un 18.5% en un 1,850%.
    it('no multiplica por cien lo que ya viene en porcentaje', () => {
      expect(percent(18.5)).toBe('18.50%');
      expect(percent(0.185)).toBe('0.19%');
      expect(percent(1250.5)).toBe('1,250.50%');
    });

    it('admite más decimales para tasas ponderadas', () => {
      expect(percent(18.2537, 4)).toBe('18.2537%');
    });
  });

  describe('redondeo a dos decimales', () => {
    // El punto flotante de JavaScript no representa los céntimos con
    // exactitud. Estos tres casos salieron de la aplicación, no de un libro.
    it('quita el ruido que dejaban los cálculos en pantalla', () => {
      // Contar 3 monedas de 0.10 más el resto de un cajón.
      expect(roundMoney(2002.2099999999998)).toBe(2002.21);
      // Restar dos importes que ya tenían dos decimales.
      expect(roundMoney(0.05000000000006821)).toBe(0.05);
      // Simular la cuota de 15,000 en 7 pagos.
      expect(roundMoney(2142.8571428571427)).toBe(2142.86);
    });

    // Esto no es un detalle: `toFixed(2)` daría 2.67 y el servidor 2.68, y un
    // conteo de caja declarado desde el navegador no cuadraría por un céntimo.
    it('redondea igual que el backend, no como toFixed', () => {
      expect(roundMoney(2.675)).toBe(2.68);
      expect(roundMoney(1.345)).toBe(1.35);
      expect(roundMoney(2.675)).not.toBe(Number((2.675).toFixed(2)));
    });

    it('conserva el valor cuando ya tiene dos decimales', () => {
      for (const valor of [0, 1000.5, 1000.55, -42.42, 1250325.75]) {
        expect(roundMoney(valor)).toBe(valor);
      }
    });

    it('no devuelve NaN ante una entrada inválida', () => {
      expect(roundMoney(Number('x'))).toBe(0);
      expect(roundMoney(null)).toBe(0);
      expect(roundMoney(Infinity)).toBe(0);
    });

    it('devuelve un número, no un texto: es cálculo, no formato', () => {
      expect(typeof roundMoney(1.005)).toBe('number');
    });
  });

  describe('cifras abreviadas', () => {
    // `Intl` con `notation: 'compact'` escribe `1,3 M` en español: coma
    // decimal en la misma pantalla donde los importes usan punto.
    it('abrevia sin cambiar de separador decimal', () => {
      expect(compactAmount(1500)).toBe('1.5 mil');
      expect(compactAmount(1250000)).toBe('1.3 M');
      expect(compactAmount(999)).toBe('999');
      expect(compactAmount(1500)).not.toContain(',5');
    });

    it('conserva el signo de una cifra negativa', () => {
      expect(compactAmount(-1500)).toBe('-1.5 mil');
    });
  });
});

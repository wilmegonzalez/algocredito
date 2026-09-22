import {
  caretAfterFormat,
  digitsBefore,
  displayMoneyValue,
  formatMoneyInput,
  parseMoneyInput,
  sanitizeMoneyText
} from './money-input.logic';

/*
 * El campo del navegador enseñaba `9455.96`: había que contar las cifras para
 * saber si eran nueve mil o noventa y cuatro mil, justo donde equivocarse
 * cuesta dinero.
 */
describe('campo de importe', () => {
  it('agrupa los miles mientras se escribe', () => {
    expect(formatMoneyInput('9000')).toBe('9,000');
    expect(formatMoneyInput('9999999')).toBe('9,999,999');
    expect(formatMoneyInput('9455.96')).toBe('9,455.96');
    expect(formatMoneyInput('')).toBe('');
  });

  it('no fuerza los centavos mientras se teclea', () => {
    // Verlos aparecer solos impediría seguir escribiéndolos.
    expect(formatMoneyInput('9000.')).toBe('9,000.');
    expect(formatMoneyInput('9000.5')).toBe('9,000.5');
    // Pero al cerrar el valor sí van los dos, para poder comparar en columna.
    expect(displayMoneyValue(9000)).toBe('9,000.00');
    expect(displayMoneyValue(9455.9)).toBe('9,455.90');
    expect(displayMoneyValue(null)).toBe('');
  });

  it('descarta lo que no es un importe', () => {
    expect(sanitizeMoneyText('9a0b0c0')).toBe('9000');
    expect(sanitizeMoneyText('-500')).toBe('500');
    // Tres decimales no existen en pesos: se recorta en vez de rechazar.
    expect(sanitizeMoneyText('10.999')).toBe('10.99');
    // Varios puntos se resuelven con el primero.
    expect(sanitizeMoneyText('10.5.7')).toBe('10.57');
  });

  it('entrega un número limpio, sin comas', () => {
    expect(parseMoneyInput('9,455.96')).toBe(9455.96);
    expect(parseMoneyInput('9,000')).toBe(9000);
    expect(parseMoneyInput('')).toBeNull();
    expect(parseMoneyInput('.')).toBeNull();
  });

  /*
   * Sin recolocar el cursor por dígitos, teclear «9000» lo deja detrás de la
   * coma recién insertada y la siguiente cifra cae en medio del número.
   */
  it('recoloca el cursor contando dígitos, no posiciones', () => {
    expect(digitsBefore('9,000', 5)).toBe(4);
    expect(digitsBefore('9,000', 1)).toBe(1);
    expect(caretAfterFormat('9,000', 4)).toBe(5);
    expect(caretAfterFormat('9,000', 1)).toBe(1);
    expect(caretAfterFormat('9,000', 0)).toBe(0);
    // Más dígitos de los que hay: al final, nunca fuera del texto.
    expect(caretAfterFormat('9,000', 9)).toBe(5);
  });
});

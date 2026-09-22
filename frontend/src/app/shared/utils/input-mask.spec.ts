import {
  applyMask,
  digitsOf,
  isMaskComplete,
  maskCaretPosition,
  maskPlaceholder
} from './input-mask';

/*
 * El campo aceptaba «asdfasd» como teléfono y solo se quejaba al guardar. Y
 * cuando sí entraba un número, cada quien lo escribía a su manera: con
 * paréntesis, con espacios o sin nada.
 */

describe('guiones de teléfono e identificación', () => {
  it('pone los guiones del teléfono dominicano mientras se teclea', () => {
    expect(applyMask('8', 'PHONE')).toBe('8');
    expect(applyMask('8095', 'PHONE')).toBe('809-5');
    expect(applyMask('8095550101', 'PHONE')).toBe('809-555-0101');
  });

  it('descarta lo que no sea un dígito, venga como venga', () => {
    expect(applyMask('asdfasd', 'PHONE')).toBe('');
    expect(applyMask('(809) 555-0101', 'PHONE')).toBe('809-555-0101');
    expect(applyMask('+1 809 555 0101', 'PHONE')).toBe('180-955-50101'.slice(0, 12));
    expect(digitsOf('(809) 555-0101')).toBe('8095550101');
  });

  it('no deja escribir más dígitos de los que el formato admite', () => {
    expect(applyMask('80955501019999', 'PHONE')).toBe('809-555-0101');
    expect(applyMask('1301234567', 'RNC')).toBe('130-12345-6');
    expect(applyMask('00112345678999', 'CEDULA')).toBe('001-1234567-8');
  });

  it('el RNC y la cédula llevan cada uno su forma', () => {
    expect(maskPlaceholder('RNC')).toBe('000-00000-0');
    expect(maskPlaceholder('CEDULA')).toBe('000-0000000-0');
    expect(maskPlaceholder('PHONE')).toBe('000-000-0000');
    expect(isMaskComplete('809-555-010', 'PHONE')).toBeFalse();
    expect(isMaskComplete('809-555-0101', 'PHONE')).toBeTrue();
    expect(isMaskComplete('130-12345-6', 'RNC')).toBeTrue();
  });

  /*
   * Sin esto, escribir en medio de un número ya formateado manda el cursor al
   * final en cada tecla y el número sale del revés.
   */
  it('deja el cursor donde estaba, contando dígitos y no guiones', () => {
    expect(maskCaretPosition('809-555-0101', 3)).toBe(3);
    // Cuatro dígitos escritos: el cursor va detrás del cuarto, ya pasado el guion.
    expect(maskCaretPosition('809-555-0101', 4)).toBe(5);
    expect(maskCaretPosition('809-555-0101', 0)).toBe(0);
    expect(maskCaretPosition('809-555-0101', 99)).toBe('809-555-0101'.length);
  });
});

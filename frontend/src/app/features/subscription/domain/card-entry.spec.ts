import { cardEntryRules, cardExpirationError, editCardInput, formatCardExpiration, formatCardNumber } from './card-entry';

describe('Entrada de tarjeta', () => {
  it('agrupa los dígitos y usa longitudes distintas según el esquema', () => {
    expect(formatCardNumber('4111-1111 1111.1111')).toBe('4111 1111 1111 1111');
    expect(formatCardNumber('378282246310005')).toBe('3782 822463 10005');
    expect(cardEntryRules('3782').numberLengths).toEqual([15]);
    expect(cardEntryRules('3782').cvcLengths).toEqual([4]);
    expect(cardEntryRules('2221').numberLengths).toEqual([16]);
    expect(cardEntryRules('2721').numberLengths).toContain(19);
    expect(formatCardNumber('555555555555444499')).toBe('5555 5555 5555 4444');
    expect(formatCardNumber('4000000000000000000')).toBe('4000 0000 0000 0000 000');
    expect(cardEntryRules('600000').cvcLengths).toEqual([3, 4]);
  });

  it('formatea escritura, pegado y autocompletado de la expiración', () => {
    expect(formatCardExpiration('02')).toBe('02');
    expect(formatCardExpiration('0229')).toBe('02/29');
    expect(formatCardExpiration('02 / 2029')).toBe('02/29');
    expect(formatCardExpiration('x02 / 29 z')).toBe('02/29');
    expect(formatCardExpiration('0229999')).toBe('02/29');
    expect(formatCardExpiration('022999')).toBe('02/29');
  });

  it('valida meses y acepta la tarjeta hasta el fin de su mes de expiración', () => {
    const now = new Date(2029, 1, 28, 23);
    expect(cardExpirationError('00/29', now)).toContain('01 y 12');
    expect(cardExpirationError('13/29', now)).toContain('01 y 12');
    expect(cardExpirationError('01/29', now)).toContain('vencida');
    expect(cardExpirationError('12/28', now)).toContain('vencida');
    expect(cardExpirationError('02/29', now)).toBe('');
    expect(cardExpirationError('02', now)).toContain('MM/AA');
  });

  it('borra al cruzar los separadores y conserva el cursor al editar intermedio', () => {
    expect(editCardInput('02/29', '0229', 2, 'deleteContentBackward', formatCardExpiration))
      .toEqual({ value: '02/9', position: 1 });
    expect(editCardInput('02/29', '0229', 2, 'deleteContentForward', formatCardExpiration))
      .toEqual({ value: '02/9', position: 2 });
    expect(editCardInput('02/29', '02/2', 4, 'deleteContentBackward', formatCardExpiration))
      .toEqual({ value: '02/2', position: 4 });
    expect(editCardInput('4111 1111', '41111111', 4, 'deleteContentBackward', formatCardNumber))
      .toEqual({ value: '4111 111', position: 3 });
  });
});

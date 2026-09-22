import {
  amountCaretPosition, cleanAmountText, formatAmountInput, formatAmountValue, parseAmount
} from './amount-input';

describe('amount-input', () => {
  it('agrupa los miles mientras se escribe', () => {
    expect(formatAmountInput('1')).toBe('1');
    expect(formatAmountInput('1234')).toBe('1,234');
    expect(formatAmountInput('100000')).toBe('100,000');
    expect(formatAmountInput('1000000')).toBe('1,000,000');
  });

  it('respeta el punto decimal y como mucho dos decimales', () => {
    expect(formatAmountInput('1000.')).toBe('1,000.');
    expect(formatAmountInput('1000.5')).toBe('1,000.5');
    expect(formatAmountInput('1000.567')).toBe('1,000.56');
    expect(formatAmountInput('.5')).toBe('.5');
  });

  it('acepta pegar con comas, espacios o moneda y se queda con el número', () => {
    expect(cleanAmountText('RD$ 1,250,325.75')).toBe('1250325.75');
    expect(formatAmountInput('RD$ 1,250,325.75')).toBe('1,250,325.75');
    expect(parseAmount('RD$ 1,250,325.75')).toBe(1250325.75);
  });

  it('quita ceros a la izquierda sin borrar un cero solo', () => {
    expect(formatAmountInput('0')).toBe('0');
    expect(formatAmountInput('007')).toBe('7');
    expect(formatAmountInput('0.5')).toBe('0.5');
  });

  it('devuelve null mientras no hay número', () => {
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('.')).toBeNull();
    expect(parseAmount('abc')).toBeNull();
  });

  it('escribe un valor ya numérico sin decimales de sobra', () => {
    expect(formatAmountValue(100000)).toBe('100,000');
    expect(formatAmountValue(1000.5)).toBe('1,000.5');
    expect(formatAmountValue(1000.25)).toBe('1,000.25');
    expect(formatAmountValue(null)).toBe('');
  });

  it('deja el cursor tras el mismo dígito aunque aparezca una coma', () => {
    // «123|4» -> «1,23|4»: tres significativos antes del cursor.
    expect(amountCaretPosition('1,234', 3)).toBe(4);
    // Al final del todo.
    expect(amountCaretPosition('1,234', 4)).toBe(5);
    expect(amountCaretPosition('1,234', 0)).toBe(0);
  });
});

import {
  REASON_MIN_LENGTH,
  SENSITIVE_REASON_MIN_LENGTH,
  reasonIsValid,
  reasonTooShortMessage
} from './reason';

describe('motivo', () => {
  it('acepta motivos cortos pero reales', () => {
    // «Baja» y «Cese» son motivos legítimos y antes quedaban rechazados.
    expect(reasonIsValid('Baja')).toBeTrue();
    expect(reasonIsValid('Cese')).toBeTrue();
  });

  it('sigue rechazando el motivo vacío o de una letra', () => {
    expect(reasonIsValid('')).toBeFalse();
    expect(reasonIsValid('x')).toBeFalse();
    expect(reasonIsValid(null)).toBeFalse();
    expect(reasonIsValid(undefined)).toBeFalse();
  });

  it('no cuenta los espacios sueltos', () => {
    expect(reasonIsValid('   ')).toBeFalse();
    expect(reasonIsValid('  ab  ')).toBeFalse();
    expect(reasonIsValid('  abc  ')).toBeTrue();
  });

  /**
   * Si el frontend admitiera menos que la base de datos, el guardado
   * fallaría con un error de restricción en vez de un mensaje claro.
   */
  it('coincide con el mínimo del backend y de la base de datos', () => {
    expect(REASON_MIN_LENGTH).toBe(3);
  });

  it('las operaciones de alto riesgo conservan su umbral largo', () => {
    expect(SENSITIVE_REASON_MIN_LENGTH).toBe(10);
    expect(reasonIsValid('Baja', SENSITIVE_REASON_MIN_LENGTH)).toBeFalse();
    expect(
      reasonIsValid('Cierre definitivo por fraude', SENSITIVE_REASON_MIN_LENGTH)
    ).toBeTrue();
  });

  it('el mensaje dice el mínimo que corresponde', () => {
    expect(reasonTooShortMessage()).toContain('3');
    expect(reasonTooShortMessage(SENSITIVE_REASON_MIN_LENGTH)).toContain('10');
  });
});

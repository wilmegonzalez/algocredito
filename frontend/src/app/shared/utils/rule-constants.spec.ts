import {
  NOTES_MIN_LENGTH,
  REASON_MIN_LENGTH,
  SENSITIVE_REASON_MIN_LENGTH,
  notesTooShortMessage,
  reasonIsValid,
  reasonTooShortMessage
} from './reason';

/**
 * Los umbrales de texto salen de una constante, no de cada plantilla.
 *
 * La aplicación tenía el número escrito a mano en veinte sitios. Cuando la
 * migración 076 bajó los motivos a tres, el backend y estos archivos dejaron
 * de coincidir: el botón «Guardar» seguía apagado con un motivo que la API
 * habría aceptado, y en un caso el mensaje decía «al menos 5 caracteres»
 * sobre un campo que validaba tres.
 *
 * Nada de esto lo nota una prueba de comportamiento: la pantalla funciona,
 * solo que exige de más. Por eso la comprobación mira el código.
 */
describe('umbrales de motivo y nota', () => {
  it('mantiene cada familia con su umbral y su orden', () => {
    // Un motivo cabe en una palabra; una explicación no; una operación de
    // alto riesgo tampoco. Deben coincidir con el backend.
    expect(REASON_MIN_LENGTH).toBe(3);
    expect(NOTES_MIN_LENGTH).toBe(5);
    expect(SENSITIVE_REASON_MIN_LENGTH).toBe(10);
    expect(REASON_MIN_LENGTH).toBeLessThan(NOTES_MIN_LENGTH);
    expect(NOTES_MIN_LENGTH).toBeLessThan(SENSITIVE_REASON_MIN_LENGTH);
  });

  it('acepta un motivo corto pero real y rechaza el que no dice nada', () => {
    expect(reasonIsValid('Baja')).toBeTrue();
    expect(reasonIsValid('  Cese  ')).toBeTrue();
    expect(reasonIsValid('ab')).toBeFalse();
    expect(reasonIsValid('')).toBeFalse();
    expect(reasonIsValid(null)).toBeFalse();
    expect(reasonIsValid('Cierre', SENSITIVE_REASON_MIN_LENGTH)).toBeFalse();
  });

  it('escribe el número del mensaje desde la constante', () => {
    // Cuando el texto llevaba el número a mano, bajar el umbral dejó doce
    // mensajes anunciando un mínimo que ya no existía.
    expect(reasonTooShortMessage()).toContain(String(REASON_MIN_LENGTH));
    expect(notesTooShortMessage()).toContain(String(NOTES_MIN_LENGTH));
    expect(reasonTooShortMessage(SENSITIVE_REASON_MIN_LENGTH))
      .toContain(String(SENSITIVE_REASON_MIN_LENGTH));
  });
});

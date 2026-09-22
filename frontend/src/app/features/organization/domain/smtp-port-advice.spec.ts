import { smtpPortWarning } from './smtp-port-advice';

/*
 * Comprobado contra Gmail: 587 con la casilla marcada falla en 176 ms con un
 * error de TLS, y el mensaje antiguo decía «verifica el host y el puerto»,
 * que estaban bien. Este aviso evita llegar a esa prueba.
 */

describe('puerto y cifrado del correo saliente', () => {
  it('avisa del 465 sin marcar y del 587 marcado', () => {
    expect(smtpPortWarning(465, false)).toContain('marca la casilla');
    expect(smtpPortWarning(587, true)).toContain('desmarca la casilla');
    expect(smtpPortWarning(25, true)).toContain('STARTTLS');
  });

  it('calla cuando la combinación es correcta', () => {
    expect(smtpPortWarning(465, true)).toBe('');
    expect(smtpPortWarning(587, false)).toBe('');
    // Un puerto propio de la empresa no se juzga: no hay regla que aplicarle.
    expect(smtpPortWarning(10025, true)).toBe('');
    expect(smtpPortWarning(10025, false)).toBe('');
  });

  it('sin puerto todavía escrito no se adelanta a opinar', () => {
    expect(smtpPortWarning(null, true)).toBe('');
    expect(smtpPortWarning(undefined, false)).toBe('');
  });
});

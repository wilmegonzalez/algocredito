import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { apiErrorMessage, apiErrorPresentation, friendlyMessage, presentHttpError } from './ui-error';

describe('presentación de errores HTTP', () => {
  it('no expone detalles técnicos', () => {
    const message = friendlyMessage(500, {
      message: 'column m.is_active does not exist',
      requestId: 'ref-123'
    }, 'ref-123');
    expect(message).not.toContain('column');
    expect(message).toContain('ref-123');
  });

  it('diferencia permisos, duplicados y validación', () => {
    expect(friendlyMessage(403, {})).toBe('No tienes permiso para realizar esta acción.');
    expect(friendlyMessage(409, { code: 'EMAIL_ALREADY_REGISTERED' }))
      .toBe('Este correo electrónico ya está registrado.');
    expect(friendlyMessage(400, {
      code: 'VALIDATION_ERROR',
      errors: { phone: ['El teléfono no es válido.'] }
    })).toBe('El teléfono no es válido.');
  });

  it('no expone errores internos de un esquema estricto', () => {
    expect(friendlyMessage(400, {
      code: 'VALIDATION_ERROR',
      globalErrors: ["Unrecognized key(s) in object: 'identifier', 'setupToken'"]
    })).toBe('Revisa los campos marcados e intenta nuevamente.');
  });

  it('extrae un mensaje API sin depender de un tipo contextual', () => {
    const error: unknown = { error: { message: 'La operación no está permitida.' } };

    expect(apiErrorMessage(error, 'Mensaje alternativo.'))
      .toBe('La operación no está permitida.');
  });

  it('usa el fallback ante valores desconocidos o cuerpos sin mensaje', () => {
    expect(apiErrorMessage(null, 'Mensaje alternativo.')).toBe('Mensaje alternativo.');
    expect(apiErrorMessage({ error: {} }, 'Mensaje alternativo.')).toBe('Mensaje alternativo.');
    expect(apiErrorMessage({ error: { message: 123 } }, 'Mensaje alternativo.'))
      .toBe('Mensaje alternativo.');
  });

  it('conserva exactamente el mensaje visible entregado por la API', () => {
    expect(apiErrorMessage({ error: { message: '' } }, 'Mensaje alternativo.')).toBe('');
    expect(apiErrorMessage({ error: { message: '  Mensaje con espacios.  ' } }, 'Mensaje alternativo.'))
      .toBe('  Mensaje con espacios.  ');
  });
});

describe('errores de comunicación y dependencias externas', () => {
  it('sin respuesta del servidor habla de la conexión, no de un fallo interno', () => {
    expect(friendlyMessage(0, {}))
      .toBe('No pudimos comunicarnos con el servidor. Revisa tu conexión.');
  });

  it('la base caída se anuncia como indisponibilidad temporal', () => {
    expect(friendlyMessage(503, { code: 'DATABASE_UNAVAILABLE' }))
      .toContain('Vuelve a intentarlo en unos segundos');
  });

  it('un 5xx controlado muestra su motivo real', () => {
    // El fallo del servidor de correo de la empresa es un 502, pero su
    // mensaje es justamente lo que hay que leer para poder arreglarlo.
    const message = friendlyMessage(502, {
      code: 'EMAIL_TEST_FAILED',
      message: 'El servidor rechazó las credenciales de correo. '
        + 'Si la cuenta tiene verificación en dos pasos, usa una contraseña '
        + 'de aplicación. (respuesta 535)'
    });

    expect(message).toContain('rechazó las credenciales');
    expect(message).toContain('535');
    expect(message).not.toContain('Ocurrió un error inesperado');
  });

  it('un 5xx sin código sigue enmascarado', () => {
    // Un fallo interno no tiene por qué contarle sus interioridades a nadie.
    expect(friendlyMessage(500, { message: 'Ocurrió un error inesperado.' }, 'abc'))
      .toContain('Código de referencia: abc');
  });

  it('un 5xx controlado con texto técnico se enmascara igualmente', () => {
    const message = friendlyMessage(502, {
      code: 'SOMETHING_FAILED',
      message: 'duplicate key value violates constraint users_pkey'
    }, 'xyz');

    expect(message).toContain('Ocurrió un error inesperado');
    expect(message).not.toContain('constraint');
  });
});


describe('rate limit presentation', () => {
  it('preserves a real 429 and shows its Retry-After without technical details', () => {
    const error = presentHttpError(new HttpErrorResponse({status:429,headers:new HttpHeaders({'Retry-After':'43'}),error:{message:'Demasiadas solicitudes.'}})) as HttpErrorResponse;
    expect(error.status).toBe(429);
    expect(error.headers.get('Retry-After')).toBe('43');
    expect(error.error.message).toBe('Demasiados intentos. Inténtalo nuevamente en 43 segundos.');
  });

  it('un cierre bloqueado por un arqueo nombra el arqueo y lleva a verlo', () => {
    const body = {
      code: 'CASH_AUDIT_BLOCKS_CLOSURE',
      message: 'No se puede cerrar esta caja: el arqueo ARQ-2026-AB12 (de caja) está en conteo. Debe resolverse o cancelarse antes del cierre.',
      details: { auditCode: 'ARQ-2026-AB12', auditType: 'CASHIER', auditStatus: 'OPEN' }
    };
    expect(friendlyMessage(409, body)).toContain('ARQ-2026-AB12');
    const presentation = apiErrorPresentation({ error: body }, 'Error');
    expect(presentation.title).toBe('Hay un arqueo en curso');
    expect(presentation.message).toContain('ARQ-2026-AB12');
    expect(presentation.items).toEqual([]);
    expect(presentation.action).toEqual({ label: 'Ver arqueos', route: '/caja', query: { vista: 'reconciliation' } });
    // La guarda de la base no conoce el arqueo: se usa el texto del catálogo.
    expect(friendlyMessage(409, { code: 'CASH_AUDIT_BLOCKS_CLOSURE' }))
      .toBe('Hay un arqueo en curso sobre esta caja, custodia o bóveda. Debe resolverse o cancelarse antes de cerrar.');
    // Un texto técnico nunca pasa, aunque el código pida el del servidor.
    expect(friendlyMessage(409, { code: 'CASH_AUDIT_BLOCKS_CLOSURE', message: 'duplicate key value violates constraint' }))
      .not.toContain('constraint');
  });
});

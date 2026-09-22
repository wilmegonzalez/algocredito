import { HttpErrorResponse } from '@angular/common/http';
import { detailItems, requiredPermissions } from './error-catalog';
import { apiErrorMessage, apiErrorPresentation, friendlyMessage, presentationForMessage, presentHttpError } from './ui-error';

describe('catálogo de errores', () => {
  it('convierte los pendientes del servidor en frases, e ignora lo que no conoce', () => {
    expect(detailItems({ openSessions: 1, pendingDeliveries: 2, openDifferences: 0, internalFlag: 7 }))
      .toEqual(['1 jornada de caja sin cerrar', '2 entregas de efectivo sin confirmar']);
    expect(detailItems(null)).toEqual([]);
    expect(requiredPermissions({ permissions: ['cash.transfers.approve'] })).toEqual(['cash.transfers.approve']);
  });

  it('un código conocido con pendientes se lee con su lista y su acción', () => {
    const error = presentHttpError(new HttpErrorResponse({
      status: 409,
      error: { code: 'CASH_VAULT_DAY_HAS_PENDING_WORK', message: 'No se puede cerrar la bóveda: 1 entrega(s) sin confirmar.', details: { pendingDeliveries: 1, openDifferences: 1 } }
    }));
    const message = apiErrorMessage(error, 'x');
    expect(message).toContain('Hay trabajo pendiente');
    expect(message).toContain('Existen: 1 entrega de efectivo sin confirmar; 1 diferencia sin resolver.');

    const view = apiErrorPresentation(error, 'x');
    expect(view.title).toBe('No se puede cerrar la bóveda');
    expect(view.items).toEqual(['1 entrega de efectivo sin confirmar', '1 diferencia sin resolver']);
    expect(view.action?.label).toBe('Revisar pendientes');
    expect(view.action?.route).toBe('/caja');
    // El texto que guardan las pantallas recupera la misma presentación.
    expect(presentationForMessage(message)?.action?.label).toBe('Revisar pendientes');
  });

  it('un permiso denegado dice qué falta sin más internals', () => {
    const view = apiErrorPresentation(presentHttpError(new HttpErrorResponse({
      status: 403,
      error: { code: 'PERMISSION_DENIED', message: 'No tienes permiso para realizar esta acción.', details: { permissions: ['cash.transfers.approve'] } }
    })), 'x');
    expect(view.message).toBe('No tienes permiso para realizar esta acción.');
    expect(view.permissions).toEqual(['cash.transfers.approve']);
    expect(view.items).toEqual([]);
  });

  it('nunca enseña el texto crudo de una guarda ni un código sin catálogo', () => {
    expect(friendlyMessage(409, { code: 'CASH_SOMETHING_NEW', message: 'La operación no está permitida en el estado actual del registro.' }))
      .toBe('La operación no está permitida en el estado actual del registro.');
    expect(friendlyMessage(409, { code: 'CASH_X', message: 'new row violates constraint cash_x_check' }))
      .toContain('Ocurrió un error inesperado');
  });
});

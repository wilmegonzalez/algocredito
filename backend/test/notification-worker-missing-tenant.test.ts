import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * Una empresa que desaparece no puede convertirse en un error repetido.
 *
 * El trabajo de notificaciones toma la lista de empresas de una vez y luego
 * las recorre. Entre la lista y el turno de cada una, la empresa puede haber
 * sido borrada. La primera escritura era `ensureNotificationSettings`, que
 * fallaba con «violates foreign key constraint
 * notification_event_settings_tenant_id_fkey» en cada vuelta del trabajo,
 * llenando el registro y aparentando un fallo del módulo de notificaciones
 * cuando lo único que pasaba es que la empresa ya no está.
 */

const FUENTE = readFileSync(
  path.resolve(
    import.meta.dirname,
    '../src/modules/notifications/notification-worker.service.ts'
  ),
  'utf8'
);

/** El cuerpo de una función, para poder mirarla aislada. */
function cuerpoDe(nombre: string): string {
  const inicio = FUENTE.indexOf(`async function ${nombre}(`);
  assert.notEqual(inicio, -1, `no se encontró ${nombre}.`);
  const siguiente = FUENTE.indexOf('\nasync function ', inicio + 1);
  return FUENTE.slice(inicio, siguiente === -1 ? undefined : siguiente);
}

test('cada recorrido por empresas comprueba que la empresa siga existiendo', () => {
  for (const nombre of ['processTenantOutbox', 'queueTenantScheduledEvents']) {
    const cuerpo = cuerpoDe(nombre);
    assert.ok(
      cuerpo.includes('tenantStillExists'),
      `${nombre} escribe sin comprobar que la empresa exista: una borrada a `
      + 'mitad del recorrido produce un error de llave foránea en cada vuelta.'
    );
  }
});

test('la comprobación ocurre antes de la primera escritura', () => {
  for (const nombre of ['processTenantOutbox', 'queueTenantScheduledEvents']) {
    const cuerpo = cuerpoDe(nombre);
    const comprobacion = cuerpo.indexOf('tenantStillExists');
    const escritura = cuerpo.indexOf('ensureNotificationSettings');
    assert.ok(
      comprobacion !== -1 && escritura !== -1 && comprobacion < escritura,
      `en ${nombre} la comprobación no precede a la escritura: el error de `
      + 'llave foránea seguiría ocurriendo.'
    );
  }
});

test('la comprobación va dentro de la transacción de la empresa', () => {
  // Comprobarlo fuera dejaría abierta la misma ventana que se quiere cerrar:
  // la empresa puede desaparecer entre la comprobación y la escritura.
  const cuerpo = cuerpoDe('processTenantOutbox');
  const transaccion = cuerpo.indexOf('withTenant');
  const comprobacion = cuerpo.indexOf('tenantStillExists');
  assert.ok(
    transaccion !== -1 && comprobacion > transaccion,
    'la comprobación se hace fuera de la transacción de la empresa.'
  );
});

test('una empresa ausente no interrumpe el resto del recorrido', () => {
  const recorrido = cuerpoDe('processNotificationOutbox');
  assert.ok(
    !recorrido.includes('throw'),
    'el recorrido por empresas lanza: una empresa borrada detendría a las demás.'
  );
});

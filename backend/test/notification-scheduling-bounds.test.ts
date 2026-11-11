import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * La generación de notificaciones programadas tiene que estar acotada, y el
 * fallo de una empresa no puede dejar sin avisos a las demás.
 *
 * Las tres consultas que llenan `notification_outbox` filtraban solo por el
 * extremo futuro —`due_date <= hoy + N`— sin cota inferior. Recorrían toda
 * cuota impaga de la historia en cada ciclo, para cada empresa, hasta agotar
 * `statement_timeout` (código 57014). Y el bucle que las recorre no capturaba
 * nada, así que la primera empresa que fallaba abortaba la vuelta entera.
 *
 * Acotar no cambia qué se notifica: la clave de deduplicación incluye la
 * fecha, así que lo anterior a la ventana ya generó su aviso y volver a
 * mirarlo solo produce filas que `ON CONFLICT DO NOTHING` descarta.
 */

const RAIZ = path.resolve(import.meta.dirname, '..');
const SERVICIO = readFileSync(
  path.join(RAIZ, 'src/modules/notifications/notification-worker.service.ts'),
  'utf8'
);
const CONFIG = readFileSync(
  path.join(RAIZ, 'src/core/config/environment.ts'),
  'utf8'
);

/** Las columnas de fecha por las que filtra cada consulta programada. */
const COLUMNAS_DE_FECHA = [
  'installment.due_date',
  'promise.promised_date',
  'action.next_follow_up_date',
  // Inactividad de cuentas (2026-11-09): día en que la cuenta queda inactiva.
  'activity.dormant_on'
];

test('las tres consultas programadas tienen cota superior e inferior', () => {
  for (const columna of COLUMNAS_DE_FECHA) {
    // El operador puede quedar en la línea siguiente por longitud, así que se
    // permite espacio en blanco cualquiera entre la columna y el comparador.
    const escapada = columna.replace(/\./g, String.raw`\.`);
    assert.ok(
      new RegExp(`${escapada}\\s*<=`).test(SERVICIO),
      `${columna} perdió su cota superior.`
    );

    assert.ok(
      new RegExp(`${escapada}\\s*>=`).test(SERVICIO),
      `${columna} no tiene cota inferior: la consulta recorre toda la `
      + 'historia en cada ciclo y agota statement_timeout.'
    );
  }
});

test('la ventana es configurable y no un número escrito a mano', () => {
  assert.ok(
    CONFIG.includes('NOTIFICATION_LOOKBACK_DAYS'),
    'la ventana no es configurable.'
  );
  // Desde la auditoría 13.2 la ventana pasa por el acotado al horizonte de
  // deduplicación: nunca mira más atrás que lo que la retención conserva.
  assert.ok(
    /Math\.min\(config\.NOTIFICATION_LOOKBACK_DAYS, config\.NOTIFICATION_REMINDER_DEDUP_DAYS\)/.test(CONFIG),
    'la ventana no está acotada al horizonte de deduplicación.'
  );
  const veces = SERVICIO.split('notificationReminderLookbackDays()').length - 1;
  assert.equal(
    veces, COLUMNAS_DE_FECHA.length,
    `la ventana se pasa a ${veces} consultas y hay ${COLUMNAS_DE_FECHA.length}.`
  );
});

test('la ventana por defecto cubre una parada larga', () => {
  const defecto = /NOTIFICATION_LOOKBACK_DAYS[^\n]*default\((\d+)\)/.exec(CONFIG);
  assert.ok(defecto, 'no se pudo leer el valor por defecto de la ventana.');
  assert.ok(
    Number(defecto[1]) >= 30,
    `la ventana por defecto es ${defecto[1]} días: una parada del trabajo más `
    + 'larga que eso dejaría vencimientos sin avisar.'
  );
});

test('el fallo de una empresa no detiene el recorrido', () => {
  const inicio = SERVICIO.indexOf('export async function queueScheduledNotifications');
  assert.notEqual(inicio, -1, 'no se encontró queueScheduledNotifications.');
  const bucle = SERVICIO.slice(inicio, SERVICIO.indexOf('\nexport ', inicio + 1));

  assert.ok(
    bucle.includes('try {') && bucle.includes('catch'),
    'el recorrido no captura el fallo de una empresa: la primera que agote el '
    + 'tiempo deja sin notificaciones a todas las siguientes.'
  );
  // La única salida anticipada permitida es cuando la base no responde: ahí
  // seguir con la siguiente empresa solo suma esperas, y el bucle de trabajos
  // vuelve más tarde. Cualquier otro error se aísla a su empresa.
  const relanzados = bucle.match(/throw/g) ?? [];
  assert.equal(relanzados.length, 1, 'el recorrido relanza el error, con lo que el aislamiento no sirve.');
  assert.ok(
    bucle.includes('if (isDatabaseUnavailable(error)) throw error;'),
    'el recorrido relanza el error, con lo que el aislamiento no sirve.'
  );
  assert.ok(
    bucle.includes('${tenantId}'),
    'el error no dice de qué empresa es: parecería un fallo global.'
  );
});

test('el recorrido respeta el cierre del servidor', () => {
  const inicio = SERVICIO.indexOf('export async function queueScheduledNotifications');
  const bucle = SERVICIO.slice(inicio, SERVICIO.indexOf('\nexport ', inicio + 1));
  assert.ok(
    bucle.includes('workersAreStopping()'),
    'el recorrido no comprueba el cierre: seguiría pidiendo conexiones a un '
    + 'pool ya cerrado y llenaría el registro de ruido en cada reinicio.'
  );
});

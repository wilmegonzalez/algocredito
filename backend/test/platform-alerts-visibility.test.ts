import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { platformAlertsBelongToTenant } from '../src/modules/operations/operations.service.js';

/*
 * Las alertas de plataforma (`tenant_id` nulo: respaldos, migraciones,
 * restauración sin probar) describen el servidor, no la cartera de una
 * empresa.
 *
 * En on-premises la empresa es dueña de ese servidor y tiene que verlas. En la
 * nube no: el cliente no puede atenderlas, y el botón «Resolver» le permitiría
 * esconderlas de quien sí administra la infraestructura.
 */

const raiz = new URL('../src/modules/operations/', import.meta.url);
const leer = (archivo: string): string =>
  readFileSync(new URL(archivo, raiz), 'utf8');

test('on-premises ve las alertas de plataforma; la nube no', () => {
  assert.equal(platformAlertsBelongToTenant('ON_PREMISES'), true);
  assert.equal(platformAlertsBelongToTenant('CLOUD'), false);
});

test('las tres consultas de alertas comparten el mismo criterio', () => {
  const servicio = leer('operations.service.ts');
  const usos = servicio.match(
    /includePlatformAlerts: platformAlertsBelongToTenant\(\)/g
  );
  assert.equal(
    usos?.length,
    3,
    'listAlerts, decideAlert y pendingWork deben usar el mismo predicado'
  );
});

test('ninguna consulta de alertas deja pasar el tenant nulo sin condición', () => {
  const consultas = leer('operations.repository.ts');
  assert.equal(
    /tenant_id IS NULL OR/.test(consultas),
    false,
    'el `tenant_id IS NULL` suelto volvería a mostrar plataforma a todo tenant'
  );
  // La lectura, la decisión y el contador: los tres puntos donde aparece.
  const guardados = consultas.match(
    /\$\d::boolean AND (?:alert\.)?tenant_id IS NULL/g
  );
  assert.equal(guardados?.length, 3);
});

test('con el interruptor apagado no se comprueba el estado del respaldo', () => {
  const monitor = leer('alert-monitor.service.ts');
  assert.match(
    monitor,
    /if \(config\.BACKUP_ALERTS_ENABLED\) \{\s*drafts\.push\(\.\.\.await backupChecks\(\)\);/
  );
  // Apagar el aviso no puede apagar también el de migraciones pendientes.
  const dentroDelGuardado = monitor
    .split('if (config.BACKUP_ALERTS_ENABLED)')[1]!
    .split('return drafts;')[0]!;
  assert.match(dentroDelGuardado, /PENDING_MIGRATIONS/);
});

test('apagar el interruptor cierra las alertas de respaldo ya abiertas', () => {
  const monitor = leer('alert-monitor.service.ts');
  assert.match(monitor, /if \(!config\.BACKUP_ALERTS_ENABLED[^)]*\)/);
  assert.match(monitor, /closeBackupAlerts/);
  assert.match(
    monitor,
    /SET status = 'RESOLVED'[\s\S]*?fingerprint = ANY\(\$1::text\[\]\)/
  );
});

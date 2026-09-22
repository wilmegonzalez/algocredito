import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ANGULAR_MAJOR_FLOOR,
  NODE_MAJOR_FLOOR,
  POSTGRES_MAJOR_FLOOR
} from '../src/core/platform-floors.js';

const raiz = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

/*
 * Las versiones se eligieron por su ciclo de vida y no por ser las últimas.
 * Cambiarlas es una decisión con consecuencias —el baseline se publica con
 * pg_dump 17 y un pg_restore anterior no sabe leerlo— así que tiene que costar
 * una línea en el diff y no pasar dentro de otro cambio.
 */
test('las versiones base del producto están fijadas', () => {
  assert.equal(POSTGRES_MAJOR_FLOOR, 17);
  assert.equal(NODE_MAJOR_FLOOR, 24);
  assert.equal(ANGULAR_MAJOR_FLOOR, 22);
});

test('el motor que corre por debajo se vigila, no se supone', () => {
  const monitor = readFileSync(
    path.join(raiz, 'src/modules/operations/alert-monitor.service.ts'), 'utf8'
  );
  assert.match(monitor, /POSTGRES_MAJOR_FLOOR/);
  assert.match(monitor, /server_version/);
  /*
   * Aviso, no bloqueo: una base con una versión vieja sirve para el día a día,
   * y tumbar el servicio por el desfase haría más daño que el desfase.
   */
  assert.match(monitor, /severity: 'WARNING'/);
});

test('los package.json cierran el rango de Node por arriba', () => {
  for (const proyecto of ['package.json', '../algocredito-frontend/package.json']) {
    const contenido = JSON.parse(
      readFileSync(path.join(raiz, proyecto), 'utf8')
    ) as { engines?: { node?: string } };
    // `>=24` a secas deja entrar la 26, que es justo lo que se quiere evitar.
    assert.equal(
      contenido.engines?.node,
      `>=${NODE_MAJOR_FLOOR} <${NODE_MAJOR_FLOOR + 1}`,
      `${proyecto} no fija la línea de Node`
    );
  }
});

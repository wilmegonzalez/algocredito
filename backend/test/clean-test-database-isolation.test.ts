import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * El limpiador no puede alcanzar la base de la aplicación.
 *
 * `build-artifact.sh` (desde package-release.sh) compila y prueba pasando a propósito una URL
 * inalcanzable en `DATABASE_URL` para que nada toque una base real. Cuando
 * este script aceptaba esa variable como alternativa, la compilación del
 * release se caía —y en un servidor con PostgreSQL local habría acabado
 * hablando con la base de producción.
 *
 * Se comprueba ejecutándolo, no leyendo su código: lo que importa es lo que
 * hace con el entorno, no cómo está escrito.
 */
const raiz = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const script = path.join(raiz, 'scripts', 'clean-test-database.mjs');

function ejecutar(env: Record<string, string | undefined>): string {
  const limpio = { ...process.env, ...env };
  for (const [clave, valor] of Object.entries(env)) {
    if (valor === undefined) delete limpio[clave];
  }
  return execFileSync(process.execPath, [script], {
    env: limpio,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

test('sin APP_TEST_DATABASE_URL se omite y devuelve 0', () => {
  const salida = ejecutar({
    APP_TEST_DATABASE_URL: undefined,
    DATABASE_URL: undefined
  });
  assert.match(salida, /Limpieza omitida/);
});

test('DATABASE_URL no habilita el borrado', () => {
  /*
   * La URL es la misma que usa `build-artifact.sh`: puerto 1, inalcanzable a
   * propósito. Si el script la usara, aquí habría un error de conexión —o,
   * peor, una conexión por socket que ignora el puerto.
   */
  const salida = ejecutar({
    APP_TEST_DATABASE_URL: undefined,
    DATABASE_URL: 'postgresql://build:build@127.0.0.1:1/build'
  });
  assert.match(
    salida, /Limpieza omitida/,
    'DATABASE_URL nunca debe seleccionar la base que se vacía'
  );
});

test('test:postgres enlaza el pool principal solo a algocredito_test', () => {
  const paquete = JSON.parse(readFileSync(
    new URL('../package.json', import.meta.url), 'utf8'
  )) as { scripts: Record<string, string> };
  const runner = readFileSync(
    new URL('../scripts/run-postgres-tests.mjs', import.meta.url), 'utf8'
  );
  assert.match(paquete.scripts['test:postgres'] ?? '', /run-postgres-tests\.mjs/);
  assert.match(runner, /testUrl === applicationUrl/);
  assert.match(runner, /algocredito_test/);
  assert.match(runner, /DATABASE_URL: testUrl/);
});

/*
 * `test:build` no puede tocar el `.env` de quien desarrolla.
 *
 * Antes lo renombraba para aislarse, y funcionaba, pero si el servidor de
 * desarrollo recargaba justo en esa ventana arrancaba sin configuración, se
 * caía y ya no volvía: el síntoma era una pantalla de acceso con «error
 * inesperado» y nada en la aplicación que lo explicara.
 *
 * El aislamiento se consigue igual apuntando dotenv a un archivo vacío, que no
 * mueve nada de nadie.
 */
test('las pruebas de build no mueven el .env del desarrollador', () => {
  const paquete = JSON.parse(readFileSync(
    new URL('../package.json', import.meta.url), 'utf8'
  )) as { scripts: Record<string, string> };
  const guion = paquete.scripts['test:build'] ?? '';

  assert.doesNotMatch(
    guion, /renameSync|\.aparcado/,
    'test:build volvió a mover el .env'
  );
  // Y sigue aislado: dotenv no lee nada y las credenciales llegan por entorno.
  assert.match(guion, /DOTENV_CONFIG_PATH=\/dev\/null/);
  assert.match(guion, /DATABASE_URL='postgresql:\/\/build:build@127\.0\.0\.1:1\//);
});

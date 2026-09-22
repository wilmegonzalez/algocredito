import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * El catálogo de denominaciones tiene que sobrevivir a una instalación nueva.
 *
 * Lo siembra el upgrade 053 y de él cuelga todo el manejo físico del
 * efectivo: la entrega del fondo inicial, el conteo a ciegas del cierre, las
 * transferencias entre custodias y el arqueo sorpresa piden denominaciones y
 * las validan contra este catálogo. Sin filas, una caja con cajero asignado
 * no se puede ni abrir.
 *
 * El baseline canónico —el respaldo con el que arranca una instalación
 * nueva— se construye excluyendo los datos de todas las tablas salvo las que
 * figuran en KEEP_DATA_TABLES. El v112 se publicó con `plans` como única
 * excepción, así que salió con el catálogo vacío. Esta prueba fija las dos
 * mitades: que la migración lo siembre y que el baseline lo conserve.
 */

const databaseRoot = new URL('../../algocredito-database/', import.meta.url).pathname;
const deploymentRoot = new URL('../../../deployment/', import.meta.url).pathname;

const DOP = ['2000', '1000', '500', '200', '100', '50', '25', '10', '5', '1'];

test('el upgrade 053 siembra el catálogo de denominaciones dominicanas', () => {
  const migration = readFileSync(
    `${databaseRoot}algocredito_upgrade_053_branch_vault_and_custody.sql`, 'utf8'
  );
  assert.match(migration, /INSERT INTO currency_denominations/);
  for (const value of DOP) {
    assert.match(
      migration, new RegExp(`\\('DOP', ${value},`),
      `Falta la denominación DOP ${value} en el catálogo.`
    );
  }
  // Reejecutable: una instalación que repita la migración no duplica el peso.
  assert.match(migration, /ON CONFLICT \(currency, face_value\) DO NOTHING/);
});

test('el baseline canónico conserva los datos del catálogo', () => {
  const builder = readFileSync(
    `${deploymentRoot}scripts/build-clean-install-backup.sh`, 'utf8'
  );
  const declared = builder.match(/KEEP_DATA_TABLES=\(([^)]*)\)/);
  assert.ok(declared, 'El constructor debe declarar KEEP_DATA_TABLES.');
  const tables = declared[1].trim().split(/\s+/);
  assert.ok(
    tables.includes('currency_denominations'),
    'Un baseline sin denominaciones instala un módulo de caja inoperable.'
  );
  assert.ok(tables.includes('plans'), 'Los planes siguen siendo catálogo base.');

  /*
   * Y que la consulta que arma las exclusiones lea ese array en vez de una
   * lista propia: tenerlas separadas fue justamente la causa —el array decía
   * una cosa y la consulta hacía otra.
   */
  assert.match(
    builder,
    /tablename <> ALL\(ARRAY\[\$KEEP_DATA_SQL_LIST\]::text\[\]\)/,
    'Las exclusiones deben derivarse de KEEP_DATA_TABLES.'
  );
  assert.doesNotMatch(
    builder, /ARRAY\['plans'\]::text\[\]/,
    'Quedó una lista de tablas escrita aparte del array.'
  );
});

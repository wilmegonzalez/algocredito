import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * `branches` no tiene columna `is_active`: su estado es `status`
 * (`ACTIVE` | `INACTIVE` | `ARCHIVED`).
 *
 * Dos consultas la daban por existente —el cambio de función operativa y la
 * asignación de cajero— y PostgreSQL respondía «column b.is_active does not
 * exist», es decir un 500 en el único camino que nombra a un Cajero o a un
 * Oficial de caja desde la aplicación. Ninguna prueba lo veía porque ambas
 * rutas solo se recorren con una sucursal de verdad.
 */
const raiz = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

function archivos(directorio: string): string[] {
  return fs.readdirSync(directorio, { withFileTypes: true }).flatMap((entrada) => {
    const completa = path.join(directorio, entrada.name);
    if (entrada.isDirectory()) return archivos(completa);
    return entrada.isFile() && completa.endsWith('.ts') ? [completa] : [];
  });
}

test('ninguna consulta pregunta por branches.is_active', () => {
  const ofensores: string[] = [];
  for (const archivo of archivos(path.join(raiz, 'src'))) {
    const contenido = fs.readFileSync(archivo, 'utf8');
    /*
     * El trozo que va desde `FROM branches` hasta donde termina esa consulta
     * —el siguiente `FROM`, el cierre del paréntesis o el fin de la plantilla—.
     * Sin ese corte, un `is_active` de otra subconsulta del mismo SQL —el de
     * `loan_products`, por ejemplo— se leía como si fuera de `branches`.
     */
    for (const coincidencia of contenido.matchAll(/FROM branches\b([\s\S]*?)(?:FROM |\)|`)/g)) {
      if (/\bis_active\b/.test(coincidencia[1] ?? '')) {
        ofensores.push(path.relative(raiz, archivo));
      }
    }
  }
  assert.deepEqual(
    [...new Set(ofensores)],
    [],
    'branches se filtra por status, no por is_active'
  );
});

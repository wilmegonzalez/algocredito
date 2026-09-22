import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Orden de las rutas con segmento fijo frente a las rutas con parámetro.
 *
 * Express resuelve por orden de declaración. Si `/clients/:id` se declara
 * antes que `/clients/document-availability`, la segunda no se alcanza
 * nunca: la primera se queda con la palabra como identificador y responde
 * 400. Es un fallo silencioso —la ruta existe, el permiso existe, el
 * controlador existe— que solo aparece al llamarla de verdad.
 *
 * Esta prueba lee los archivos de rutas y comprueba la regla en todos, no
 * solo en el caso que ya se corrigió.
 */

const MODULES_DIRECTORY = new URL('../src/modules/', import.meta.url).pathname;

interface DeclaredRoute {
  method: string;
  path: string;
  line: number;
}

/** Extrae las rutas declaradas, en el orden en que Express las verá. */
function declaredRoutes(source: string): DeclaredRoute[] {
  const routes: DeclaredRoute[] = [];
  const pattern =
    /\.(get|post|put|patch|delete)\s*\(\s*(?:\r?\n\s*)?['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(pattern)) {
    routes.push({
      method: match[1],
      path: match[2],
      line: source.slice(0, match.index ?? 0).split('\n').length
    });
  }
  return routes;
}

/** Segmentos del camino, con `:algo` marcado como parámetro. */
function segments(path: string): string[] {
  return path.split('/').filter((segment) => segment.length > 0);
}

/**
 * Si una ruta con parámetro captura a otra con segmento fijo.
 *
 * `/clients/:id` captura `/clients/document-availability`; no captura
 * `/clients/:id/approval-history`, que tiene más segmentos.
 */
function shadows(withParameter: string, withLiteral: string): boolean {
  const left = segments(withParameter);
  const right = segments(withLiteral);
  if (left.length !== right.length) return false;
  let sawParameter = false;
  for (let index = 0; index < left.length; index += 1) {
    const parameter = left[index].startsWith(':');
    if (parameter) {
      sawParameter = true;
      // Un parámetro captura cualquier segmento fijo, pero no otro
      // parámetro: ahí no hay ambigüedad que resolver.
      if (right[index].startsWith(':')) return false;
      continue;
    }
    if (left[index] !== right[index]) return false;
  }
  return sawParameter;
}

function routerFiles(): string[] {
  const found: string[] = [];
  for (const moduleName of readdirSync(MODULES_DIRECTORY)) {
    const directory = join(MODULES_DIRECTORY, moduleName);
    let entries: string[];
    try {
      entries = readdirSync(directory);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.endsWith('.routes.ts')) found.push(join(directory, entry));
    }
  }
  return found;
}

test('ninguna ruta con parámetro tapa a otra con segmento fijo', () => {
  const problems: string[] = [];
  for (const file of routerFiles()) {
    const routes = declaredRoutes(readFileSync(file, 'utf8'));
    for (let first = 0; first < routes.length; first += 1) {
      for (let second = first + 1; second < routes.length; second += 1) {
        const earlier = routes[first];
        const later = routes[second];
        if (earlier.method !== later.method) continue;
        if (!shadows(earlier.path, later.path)) continue;
        problems.push(
          `${file.split('/src/')[1]}: ${earlier.method.toUpperCase()} ` +
          `${earlier.path} (línea ${earlier.line}) impide alcanzar ` +
          `${later.path} (línea ${later.line}). Declara la ruta con ` +
          'segmento fijo antes que la del parámetro.'
        );
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('la comprobación de duplicados se declara antes que /clients/:id', () => {
  const source = readFileSync(
    join(MODULES_DIRECTORY, 'customers', 'customers.routes.ts'),
    'utf8'
  );
  const availability = source.indexOf("'/clients/document-availability'");
  const byIdentifier = source.indexOf("'/clients/:id'");
  assert.ok(availability > 0, 'la ruta de disponibilidad debe existir');
  assert.ok(byIdentifier > 0, 'la ruta por identificador debe existir');
  assert.ok(
    availability < byIdentifier,
    'document-availability debe declararse antes que /clients/:id'
  );
});

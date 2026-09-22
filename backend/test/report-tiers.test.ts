import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * Básicos y avanzados, contra el catálogo real.
 *
 * La división vive en el frontend porque es una decisión de producto, pero los
 * códigos son del backend: si un reporte se renombra o se retira, la lista de
 * básicos se queda apuntando a un código que ya no existe y el plan básico
 * pierde en silencio un reporte que sí debía incluir.
 */

const raiz = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const catalogo = fs.readFileSync(
  path.join(raiz, 'src/modules/reports/report-catalog.ts'), 'utf8'
);
const niveles = fs.readFileSync(
  path.join(
    raiz, '..', 'algocredito-frontend',
    'src/app/features/reports/domain/report-tiers.ts'
  ),
  'utf8'
);

function codigosDelCatalogo(): string[] {
  return [...catalogo.matchAll(/code:\s*'([A-Z_]+)'/g)]
    .map((match) => match[1] as string)
    .filter((code) => code !== 'ReportCode');
}

function codigosBasicos(): string[] {
  const bloque = /BASIC_REPORT_CODES[^[]*\[([\s\S]*?)\]/.exec(niveles);
  assert.ok(bloque, 'no se encontró la lista de reportes básicos');
  return [...bloque[1]!.matchAll(/'([A-Z_]+)'/g)].map((match) => match[1] as string);
}

test('todo reporte básico existe en el catálogo del servidor', () => {
  const publicados = new Set(codigosDelCatalogo());
  assert.ok(publicados.size > 20, 'el catálogo debería tener decenas de reportes');
  for (const code of codigosBasicos()) {
    assert.ok(
      publicados.has(code),
      `${code} está marcado como básico pero ya no existe en el catálogo`
    );
  }
});

/*
 * Los avanzados no se enumeran: es todo lo demás. Lo que sí se comprueba es
 * que la división siga siendo una división —ni todo básico, ni todo avanzado—,
 * porque cualquiera de los dos extremos vacía de sentido el plan.
 */
test('la división reparte el catálogo, no lo deja de un solo lado', () => {
  const total = codigosDelCatalogo().length;
  const basicos = codigosBasicos().length;
  assert.ok(basicos > 0, 'sin básicos, el plan de entrada no sirve para operar');
  assert.ok(
    basicos < total,
    'sin avanzados, no hay nada que distinga a los planes superiores'
  );
});

test('las listas de préstamos y clientes se mantienen en el plan básico', () => {
  const basicos = new Set(codigosBasicos());
  for (const code of ['LOANS', 'INSTALLMENTS', 'CLIENTS', 'COLLECTIONS_PERIOD']) {
    assert.ok(basicos.has(code), `${code} debe seguir siendo básico`);
  }
});

test('caja y nómina no entran como básicos', () => {
  const basicos = codigosBasicos();
  for (const code of basicos) {
    assert.ok(
      !code.startsWith('PAYROLL') && !code.startsWith('EMPLOYEE')
        && !code.startsWith('CASH_'),
      `${code} pertenece a un módulo especializado y no puede ser básico`
    );
  }
});

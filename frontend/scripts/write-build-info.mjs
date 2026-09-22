#!/usr/bin/env node
/*
 * Escribe la versión del paquete en un archivo que el bundle puede leer.
 *
 * El cliente compilado no tiene acceso a `package.json` en el navegador, e
 * importarlo entero metería en el bundle la lista de dependencias. La pantalla
 * «Acerca de» necesita la versión con la que se compiló —es la que permite ver
 * si el navegador está sirviendo una publicación distinta de la del API— así
 * que se genera aquí, antes de compilar.
 *
 * El archivo se versiona con su valor actual para que `ng serve` y las pruebas
 * funcionen sin ejecutar este guion, y una prueba comprueba que no se quede
 * atrás respecto a `package.json`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const paquete = JSON.parse(
  readFileSync(path.join(raiz, 'package.json'), 'utf8')
);
const destino = path.join(raiz, 'src/app/core/build-info.ts');

const contenido = `/**
 * Versión con la que se compiló este cliente.
 *
 * Lo genera \`scripts/write-build-info.mjs\` antes de cada compilación. No se
 * edita a mano: \`npm run build\` lo vuelve a escribir desde \`package.json\`.
 */
export const FRONTEND_VERSION = '${paquete.version}';
`;

const anterior = (() => {
  try { return readFileSync(destino, 'utf8'); } catch { return ''; }
})();
if (anterior !== contenido) {
  writeFileSync(destino, contenido);
  console.log(`build-info actualizado a ${paquete.version}`);
}

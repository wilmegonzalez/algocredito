// Extrae el catálogo de permisos de la aplicación para la metadata del release.
//
// Vive en su propio archivo y no incrustado en el script de bash a propósito.
// Lleva comillas simples, dobles y barras invertidas a la vez, y tres
// despliegues seguidos se detuvieron por fragmentos así entrecomillados dentro
// de otro entrecomillado. Un archivo aparte no puede romperse por eso.
//
// Uso: node extract-permissions.js <permissions.ts> <salida.json>
'use strict';

const fs = require('node:fs');

const [, , origen, destino] = process.argv;
if (!origen || !destino) {
  console.error('Uso: extract-permissions.js <permissions.ts> <salida.json>');
  process.exit(64);
}

const texto = fs.readFileSync(origen, 'utf8');

// Las claves se declaran como `key: 'algo.accion'`. Se leen con una expresión
// y no importando el módulo porque en el momento de compilar todavía no hay
// TypeScript transpilado, y hacerlo depender del build ataría la descripción
// del release a que el build ya haya funcionado.
const encontradas = [...texto.matchAll(/\bkey:\s*['"]([a-z0-9][a-z0-9.-]*)['"]/g)]
  .map((coincidencia) => coincidencia[1]);

// Ordenado y sin repetir: dos compilaciones del mismo código tienen que
// producir exactamente el mismo archivo. Si el orden dependiera de cómo está
// escrito el fuente, cualquier comparación posterior mostraría diferencias
// que no son diferencias.
const permisos = [...new Set(encontradas)].sort();

if (permisos.length === 0) {
  console.error(
    `No se extrajo ningún permiso de ${origen}: el formato del archivo cambió.`
  );
  console.error('  Se prefiere fallar a escribir un catálogo vacío, que haría');
  console.error('  parecer que el release eliminó todos los permisos.');
  process.exit(65);
}

fs.writeFileSync(
  destino,
  `${JSON.stringify({ permissions: permisos, count: permisos.length }, null, 2)}\n`
);

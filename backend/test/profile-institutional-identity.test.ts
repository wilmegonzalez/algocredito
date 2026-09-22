import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { profileRouter } from '../src/modules/profile/profile.routes.js';

const raiz = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const leer = (rel: string) => readFileSync(path.join(raiz, rel), 'utf8');

/*
 * Nombre, correo y usuario identifican a la persona dentro de la empresa:
 * firman préstamos y recibos, y encabezan cada línea de la auditoría. Si cada
 * quien puede cambiarlos, los registros pasan a hablar de alguien que ya no se
 * llama así, y no queda forma de saber quién operó.
 *
 * Los administra quien tiene permiso sobre el equipo. Aquí se comprueba que la
 * puerta propia no exista, no que esté cerrada: una ruta que acepta cuerpo y
 * responde 403 invita a insistir y deja el camino puesto para reabrirla.
 */

/** Las rutas que el enrutador de perfil registra de verdad. */
function rutasDePerfil(): string[] {
  const aplicacion = express();
  aplicacion.use('/api/auth', profileRouter);
  const rutas: string[] = [];
  for (const capa of (profileRouter as unknown as {
    stack: { route?: { path: string; methods: Record<string, boolean> } }[];
  }).stack) {
    if (!capa.route) continue;
    for (const metodo of Object.keys(capa.route.methods)) {
      rutas.push(`${metodo.toUpperCase()} ${capa.route.path}`);
    }
  }
  return rutas.sort();
}

test('el perfil propio no ofrece por dónde cambiar la identidad', () => {
  const rutas = rutasDePerfil();
  assert.equal(
    rutas.includes('PATCH /profile'), false,
    'la identidad institucional no se edita desde el perfil propio'
  );
  // Y lo que sí es del usuario sigue estando donde estaba.
  assert.ok(rutas.includes('GET /profile'));
  assert.ok(rutas.includes('PATCH /profile/session-preference'));
  assert.ok(rutas.includes('POST /change-password'));
});

test('no queda validador de nombre propio que invite a reabrirlo', () => {
  const flujo = leer('src/modules/auth/auth-flow.service.ts');
  assert.doesNotMatch(flujo, /profileUpdateSchema/);
  const servicio = leer('src/modules/profile/profile.service.ts');
  assert.doesNotMatch(servicio, /patchProfile\b(?!SessionPreference)/);
  // El UPDATE del nombre desapareció con él.
  assert.doesNotMatch(servicio, /UPDATE users\s+SET name/);
});

/*
 * La otra mitad de la regla: quien SÍ tiene permiso los sigue administrando.
 * Cerrar la puerta propia sin dejar la administrada convertiría un dato
 * equivocado en un dato para siempre.
 */
test('quien administra el equipo sí puede corregirlos', () => {
  const rutas = leer('src/modules/users/users.routes.ts');
  assert.match(
    rutas,
    /'\/users\/:membershipId'[\s\S]{0,80}allowPermission\('team\.manage'\)/
  );
  const esquemas = leer('src/shared/http/request-helpers.ts');
  const bloque = esquemas.slice(
    esquemas.indexOf('export const teamMemberUpdateSchema'),
    esquemas.indexOf('export const memberScheduleSchema')
  );
  for (const campo of ['firstName', 'lastName', 'username', 'email']) {
    assert.match(bloque, new RegExp(`${campo}:`), `${campo} debe ser administrable`);
  }
});

import { z } from 'zod';

/**
 * Interruptores de sí/no que llegan por la barra de direcciones.
 *
 * En una URL todo es texto, y ahí `z.coerce.boolean()` es una trampa: hace
 * `Boolean(valor)`, así que **cualquier cadena no vacía vale `true`**.
 *
 *   Boolean('true')  === true
 *   Boolean('false') === true   <-- lo contrario de lo que dice
 *   Boolean('0')     === true   <-- lo contrario de lo que dice
 *
 * No es una hipótesis. La pantalla «Mis tareas» pedía
 * `/operations/work-inbox?mine=false` para enseñar todo el alcance del
 * usuario, el backend lo leía como `mine=true`, y la pestaña «Todo mi
 * alcance» devolvía siempre la cartera propia. Con nada asignado, la
 * pantalla decía que no había trabajo mientras el panel de inicio contaba
 * cinco tareas.
 *
 * Aquí solo se aceptan las dos palabras, y cualquier otra cosa cae al valor
 * por defecto en vez de convertirse en `true` en silencio.
 */
export function booleanQueryFlag(porDefecto: boolean) {
  return z
    .enum(['true', 'false'])
    .transform((valor) => valor === 'true')
    .catch(porDefecto);
}

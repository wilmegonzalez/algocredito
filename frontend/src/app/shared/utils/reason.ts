/**
 * Longitud mínima de un motivo, en un solo sitio.
 *
 * Cada operación que retira, traslada, archiva o revierte algo pide un
 * motivo, y está bien que lo pida: es lo que permite reconstruir después por
 * qué se hizo. Lo que no aportaba nada era el umbral de cinco caracteres:
 * «Baja» y «Cese» son motivos legítimos y quedaban rechazados, mientras que
 * quien quería saltarse el control escribía «xxxxx» igual de rápido.
 *
 * Tres impide el motivo vacío o de una letra, que es lo único que un contador
 * de caracteres puede garantizar. **Debe coincidir con `REASON_MIN_LENGTH`
 * del backend y con la restricción de la base de datos**: si aquí se pidiera
 * menos, el guardado fallaría con un error de restricción en lugar de un
 * mensaje claro.
 */
export const REASON_MIN_LENGTH = 3;

/**
 * Mínimo de una nota, explicación o resolución.
 *
 * No es lo mismo que un motivo. Un motivo dice **por qué** y cabe en una
 * palabra: «Baja», «Cese». Una explicación de un descuadre de caja o la
 * resolución de un arqueo son un relato corto, y ahí cinco caracteres sí
 * filtran algo. Coincide con `NOTES_MIN_LENGTH` del backend.
 */
export const NOTES_MIN_LENGTH = 5;

/**
 * Mínimo para operaciones de alto riesgo.
 *
 * Anonimizar un cliente, revertir una operación financiera o restablecer el
 * segundo factor de alguien no se explican en una palabra.
 */
export const SENSITIVE_REASON_MIN_LENGTH = 10;

/** Si el motivo escrito alcanza el mínimo, ignorando espacios sueltos. */
export function reasonIsValid(
  value: string | null | undefined,
  minimum: number = REASON_MIN_LENGTH
): boolean {
  return (value ?? '').trim().length >= minimum;
}

/** Mensaje único para cuando el motivo se queda corto. */
export function reasonTooShortMessage(
  minimum: number = REASON_MIN_LENGTH
): string {
  return `Escribe un motivo de al menos ${minimum} caracteres.`;
}

/** Mensaje único para cuando una nota o explicación se queda corta. */
export function notesTooShortMessage(
  minimum: number = NOTES_MIN_LENGTH
): string {
  return `Escribe una explicación de al menos ${minimum} caracteres.`;
}

import type { ClientForm } from './clients-page.types';

/**
 * Formulario progresivo del cliente.
 *
 * Registrar a alguien pide seis datos, no dieciocho. El resto —ocupación,
 * provincia, municipio, sector, notas— se pliega hasta que hace falta.
 *
 * Dos reglas que este módulo garantiza y que las pruebas fijan:
 *
 *   1. **Un campo obligatorio nunca se pliega.** Si la empresa exige la
 *      dirección, la dirección se ve desde el principio; de lo contrario el
 *      formulario sería inválido por un campo que nadie puede encontrar.
 *   2. **Un campo con contenido nunca se pliega.** Al editar una ficha, o al
 *      recuperar un borrador, lo que ya está escrito debe verse. Esconder
 *      datos existentes es la forma más rápida de perderlos sin querer.
 *
 * Se resuelve aquí, fuera de la plantilla, para poder probarlo sin
 * navegador.
 */

/** Campos que viven en el bloque plegable. */
export const OPTIONAL_CLIENT_FIELDS = [
  'address',
  'province',
  'municipality',
  'sector',
  'occupation',
  'notes'
] as const;

export type OptionalClientField = (typeof OPTIONAL_CLIENT_FIELDS)[number];

export interface ClientFormRequirements {
  requireClientAddress: boolean;
}

function filled(value: unknown): boolean {
  return typeof value === 'string' ? value.trim().length > 0 : Boolean(value);
}

/**
 * Campos opcionales que deben mostrarse siempre, fuera del plegable.
 *
 * Hoy solo la dirección puede ser obligatoria por configuración de la
 * empresa; se resuelve por lista para que añadir otra exigencia no obligue
 * a tocar la plantilla.
 */
export function alwaysVisibleFields(
  requirements: ClientFormRequirements
): OptionalClientField[] {
  return requirements.requireClientAddress ? ['address'] : [];
}

export function isFieldAlwaysVisible(
  field: OptionalClientField,
  requirements: ClientFormRequirements
): boolean {
  return alwaysVisibleFields(requirements).includes(field);
}

/** Cuántos campos plegables llevan algo escrito. */
export function filledOptionalCount(
  model: Partial<ClientForm>,
  requirements: ClientFormRequirements
): number {
  return OPTIONAL_CLIENT_FIELDS.filter(
    (field) =>
      !isFieldAlwaysVisible(field, requirements) &&
      filled(model[field as keyof ClientForm])
  ).length;
}

/**
 * Si el bloque adicional debe abrirse solo al montar el formulario.
 *
 * Se abre al editar y al recuperar un borrador con datos; se mantiene
 * plegado en un alta nueva y vacía, que es el caso frecuente.
 */
export function shouldExpandDetails(input: {
  model: Partial<ClientForm>;
  editing: boolean;
  requirements: ClientFormRequirements;
}): boolean {
  if (input.editing) return true;
  return filledOptionalCount(input.model, input.requirements) > 0;
}

/** Texto del botón que despliega el bloque. */
export function detailsToggleLabel(input: {
  expanded: boolean;
  filledCount: number;
}): string {
  if (input.expanded) return 'Ocultar información adicional';
  if (input.filledCount > 0) {
    return `Información adicional (${input.filledCount} con datos)`;
  }
  return 'Añadir información adicional';
}

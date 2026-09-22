/**
 * Borradores de formularios largos.
 *
 * El problema real que resuelve: alguien lleva veinte minutos capturando un
 * cliente, se le cierra el navegador o se queda sin conexión, y lo pierde
 * todo.
 *
 * **Los borradores viven solo en el navegador.** No se mandan al servidor
 * hasta que la persona confirma. Guardarlos en la base crearía clientes y
 * solicitudes a medio hacer que aparecerían en listados, informes y
 * contadores sin que nadie los haya dado de alta: el remedio sería peor.
 * Además, así funciona sin conexión, que es justo uno de los casos.
 *
 * Cómo se evitan los duplicados:
 *
 *   * Cada borrador lleva un `draftId` estable desde que se abre el
 *     formulario. Cuando la operación admite clave de idempotencia
 *     —préstamos, pagos—, se usa esa misma, así que confirmar dos veces
 *     desde dos pestañas crea **un** registro, no dos.
 *   * Al confirmar con éxito, el borrador se descarta. Un borrador que
 *     sobreviviera a su propio envío es exactamente lo que produce
 *     duplicados al recuperarlo después.
 *
 * Este módulo es puro: decide claves, caducidad y qué se guarda. El acceso
 * al almacenamiento vive en el servicio, para poder probar esto sin
 * navegador.
 */

export const DRAFT_PREFIX = 'algocredito.draft';

/** Un borrador viejo estorba más de lo que ayuda. */
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Formato del borrador guardado. Se versiona porque el formulario cambia:
 * recuperar un borrador con la forma de hace tres versiones metería datos
 * en campos que ya no significan lo mismo.
 */
export const DRAFT_VERSION = 1;

export interface StoredDraft<T> {
  version: number;
  draftId: string;
  savedAt: number;
  value: T;
}

/**
 * Clave del borrador.
 *
 * Lleva empresa y usuario: en un equipo que comparte un ordenador, o en
 * alguien que atiende dos empresas, el borrador de uno no puede aparecer en
 * la pantalla del otro.
 */
export function draftKey(input: {
  kind: string;
  tenantId: string;
  userId: string;
}): string {
  return `${DRAFT_PREFIX}.${input.kind}.${input.tenantId}.${input.userId}`;
}

/**
 * Si un borrador guardado sigue siendo utilizable.
 *
 * Se descarta cuando cambió el formato o cuando lleva demasiado tiempo:
 * recuperar algo de hace un mes suele sorprender más que ayudar.
 */
export function isUsableDraft<T>(
  draft: StoredDraft<T> | null,
  now: number = Date.now()
): draft is StoredDraft<T> {
  if (!draft) return false;
  if (draft.version !== DRAFT_VERSION) return false;
  if (!draft.draftId) return false;
  if (!Number.isFinite(draft.savedAt)) return false;
  return now - draft.savedAt <= DRAFT_TTL_MS;
}

export function parseDraft<T>(raw: string | null): StoredDraft<T> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredDraft<T>;
    return typeof parsed === 'object' && parsed !== null ? parsed : null;
  } catch {
    // Un borrador ilegible se trata como inexistente: nunca debe impedir
    // abrir el formulario.
    return null;
  }
}

/**
 * Si el contenido merece guardarse.
 *
 * Un formulario recién abierto, o con solo un carácter suelto, no es
 * trabajo que perder. Guardarlo llenaría el almacenamiento de ruido y
 * ofrecería recuperar la nada.
 */
export function worthSaving(
  value: Record<string, unknown>,
  minimumFilledFields = 2,
  ignoredFields: readonly string[] = []
): boolean {
  const filled = Object.entries(value).filter(([name, field]) => {
    // Un desplegable que ya viene con un valor por defecto no es trabajo de
    // nadie. Contarlo hacía que un formulario recién abierto pareciera
    // digno de guardarse, justo lo que esta función debe impedir.
    if (ignoredFields.includes(name)) return false;
    if (field === null || field === undefined) return false;
    if (typeof field === 'string') return field.trim().length > 1;
    if (typeof field === 'number') return Number.isFinite(field);
    if (typeof field === 'boolean') return false;
    if (Array.isArray(field)) return field.length > 0;
    return true;
  });
  return filled.length >= minimumFilledFields;
}

/** Antigüedad en palabras, para explicar qué se está recuperando. */
export function draftAgeLabel(
  savedAt: number,
  now: number = Date.now()
): string {
  const minutes = Math.floor((now - savedAt) / 60_000);
  if (minutes < 1) return 'hace unos segundos';
  if (minutes < 60) {
    return minutes === 1 ? 'hace 1 minuto' : `hace ${minutes} minutos`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? 'hace 1 hora' : `hace ${hours} horas`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'hace 1 día' : `hace ${days} días`;
}

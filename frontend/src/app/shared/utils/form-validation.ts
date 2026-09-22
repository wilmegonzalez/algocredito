/**
 * Validación de formularios: enfocar el primer campo inválido y resumir
 * cuando hay varios.
 *
 * El navegador marca los campos, pero en un formulario largo el que falla
 * puede estar fuera de la vista: se desplaza y se enfoca. El resumen solo
 * aparece con dos o más errores; con uno, el propio campo ya lo dice.
 */

const INVALID_SELECTOR = [
  '.ng-invalid[name]',
  'input:invalid',
  'select:invalid',
  'textarea:invalid',
  '[aria-invalid="true"]'
].join(', ');

/** Enfoca el primer control inválido dentro de `root`; devuelve si había alguno. */
export function focusFirstInvalid(root: ParentNode | null | undefined): boolean {
  if (!root) return false;
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(INVALID_SELECTOR))
    .filter((element) => element.matches('input, select, textarea') && !(element as HTMLInputElement).disabled);
  const first = candidates[0];
  if (!first) return false;
  first.scrollIntoView({ block: 'center', behavior: 'smooth' });
  first.focus({ preventScroll: true });
  return true;
}

export interface FormErrorSummaryItem {
  /** Texto de la etiqueta del campo, tal como lo lee la persona. */
  label: string;
  /** Mensaje del campo si la plantilla lo escribió; si no, uno general. */
  message: string;
  name: string;
}

/**
 * Errores visibles del formulario, leyendo lo que la plantilla ya dice: la
 * etiqueta del campo y su `.field-error` si existe. No inventa mensajes
 * técnicos ni traduce claves de validación.
 */
export function collectFormErrors(root: ParentNode | null | undefined): FormErrorSummaryItem[] {
  if (!root) return [];
  const items: FormErrorSummaryItem[] = [];
  const seen = new Set<string>();
  for (const control of Array.from(root.querySelectorAll<HTMLElement>(INVALID_SELECTOR))) {
    if (!control.matches('input, select, textarea') || (control as HTMLInputElement).disabled) continue;
    const name = control.getAttribute('name') ?? control.id ?? '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const label = control.closest('label');
    const labelText = (label?.firstChild?.textContent ?? label?.textContent ?? name)
      .replace(/\*/g, '').replace(/\s+/g, ' ').trim();
    const fieldError = label?.querySelector('.field-error')?.textContent?.trim() ?? '';
    items.push({
      name,
      label: labelText || name,
      message: fieldError || 'Revisa este campo.'
    });
  }
  return items;
}

/** El resumen solo se muestra con varios errores; con uno basta el campo. */
export function shouldShowSummary(items: readonly FormErrorSummaryItem[]): boolean {
  return items.length >= 2;
}

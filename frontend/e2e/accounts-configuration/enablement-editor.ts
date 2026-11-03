import {expect, type Locator} from '@playwright/test';

/**
 * Abre el editor de la declaración por la única entrada que la pantalla ofrece en cada estado:
 * la acción principal (sin solicitud, borrador, subsanación) o, con una autorización vigente,
 * «Actualizar la declaración» dentro de sus detalles. Nunca hay ambas a la vez.
 */
export async function openDeclarationEditor(section: Locator) {
  const primary = section.getByTestId('enablement-edit');
  const update = section.getByTestId('enablement-update');
  await expect.poll(async () => await primary.count() + await update.count()).toBe(1);
  if (await primary.count()) await primary.click();
  else {
    // El desplegable puede seguir abierto de una edición anterior: abrirlo sin alternar.
    const details = section.locator('details:has([data-testid="enablement-update"])').last();
    if (!(await details.evaluate(d => (d as HTMLDetailsElement).open))) await details.locator('summary').click();
    await update.click();
  }
  await expect(section.getByTestId('enablement-form')).toBeVisible();
}

import { expect, type Locator, type Page } from '@playwright/test';

/**
 * La barra lateral, y solo ella.
 *
 * Los accesos rápidos del panel repiten enlaces del menú («Usuarios»,
 * «Reportes»), así que buscar un enlace por nombre en toda la página da dos
 * resultados y Playwright, en modo estricto, se niega a elegir. Aquí se
 * mira dentro del `<nav>`.
 */
export function sidebar(page: Page): Locator {
  return page.getByRole('navigation').first();
}

/**
 * Abre una sección del menú, desplegando su grupo si está plegado.
 *
 * Los grupos se pliegan y recuerdan su estado: un enlace de un grupo plegado
 * existe en el DOM pero el botón del encabezado intercepta el clic. Se
 * despliega primero, como haría cualquier persona.
 */
export async function openSidebarLink(page: Page, name: RegExp): Promise<void> {
  const link = sidebar(page).getByRole('link', { name }).first();
  // Un grupo plegado anima su altura: el enlace cuenta como «visible» para
  // Playwright aunque el encabezado lo tape. Se mira el estado del botón.
  const group = link.locator('xpath=ancestor::*[starts-with(@id, "nav-group-")]').first();
  if (await group.count()) {
    const groupId = await group.getAttribute('id');
    const toggle = sidebar(page).locator(`button.nav-toggle[aria-controls="${groupId}"]`);
    if (await toggle.count() && await toggle.getAttribute('aria-expanded') === 'false') {
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    }
  }
  await expect(link).toBeVisible();
  await link.click();
}

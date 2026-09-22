import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { E2ETenant } from './seed';
import { openSidebarLink } from './navigation';

/**
 * Pantallas principales a ancho de móvil y de escritorio, contra la
 * aplicación real: sin desplazamiento horizontal, con el título visible y sin
 * errores de consola. Un cambio de estilos que rompa la disposición en 375 px
 * se ve aquí antes que en un teléfono.
 */
test.describe.configure({ mode: 'serial' });

const tenant: E2ETenant = JSON.parse(readFileSync('e2e/.tenant.json', 'utf8'));

const SCREENS: Array<{ name: RegExp; url: RegExp }> = [
  { name: /^Clientes$/, url: /\/clientes/ },
  { name: /^Préstamos$/, url: /\/prestamos/ },
  { name: /^Pagos$/, url: /\/pagos/ },
  { name: /^Mora y cobranza$/, url: /\/cobranza/ },
  { name: /^Contabilidad$/, url: /\/contabilidad/ },
  { name: /^Reportes$/, url: /\/reportes/ },
  { name: /^Empresa y políticas$/, url: /\/configuracion/ }
];

for (const viewport of [{ label: 'móvil', width: 375, height: 812 }, { label: 'escritorio', width: 1280, height: 800 }]) {
  test.describe(`a ${viewport.label} (${viewport.width}px)`, () => {
    let context: BrowserContext;
    let page: Page;
    const consoleErrors: string[] = [];

    test.beforeAll(async ({ browser }) => {
      context = await browser.newContext({ storageState: undefined, viewport: { width: viewport.width, height: viewport.height } });
      page = await context.newPage();
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      await page.goto('/acceso');
      await page.getByLabel(/Correo electrónico o usuario/i).fill(tenant.username);
      await page.getByLabel(/^Contraseña/i).fill(tenant.password);
      await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
      await page.waitForURL(/\/inicio/, { timeout: 30_000 });
    });

    test.afterAll(async () => {
      await context?.close();
    });

    async function noHorizontalScroll(): Promise<void> {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'la página no debe desplazarse en horizontal').toBeLessThanOrEqual(1);
    }

    async function openMenuIfMobile(): Promise<void> {
      const menu = page.getByRole('button', { name: /Abrir menú/i });
      if (await menu.isVisible()) await menu.click();
    }

    test('el panel cabe en el ancho', async () => {
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await noHorizontalScroll();
    });

    for (const screen of SCREENS) {
      test(`${screen.name.source.replace(/[\^$]/g, '')} cabe en el ancho`, async () => {
        await openMenuIfMobile();
        await openSidebarLink(page, screen.name);
        await expect(page).toHaveURL(screen.url);
        await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible();
        await noHorizontalScroll();
      });
    }

    test('la caja cabe en el ancho', async () => {
      // Sin función de Cajero el menú no la ofrece, pero la pantalla existe
      // y debe cargar por su dirección.
      await page.goto('/caja');
      await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible();
      await noHorizontalScroll();
    });

    test('la ficha del préstamo cabe en el ancho', async () => {
      await page.goto(`/prestamos/${tenant.loanId}`);
      await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible();
      await noHorizontalScroll();
    });

    test('no hubo errores de consola', () => {
      // Un 401/403 de una consulta opcional lo enseña la pantalla; aquí se
      // busca lo que rompe: excepciones de Angular.
      expect(consoleErrors.filter((text) => /ERROR|TypeError|NG0/.test(text))).toEqual([]);
    });
  });
}

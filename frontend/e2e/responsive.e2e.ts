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
  // Desde 1.3.12 Contabilidad es un grupo con secciones (app-shell: ACCOUNTING_GROUPS); se abre «Registros».
  { name: /^Registros$/, url: /\/contabilidad/ },
  { name: /^Reportes$/, url: /\/reportes/ },
  { name: /^Empresa y políticas$/, url: /\/configuracion/ }
];

for (const viewport of [{ label: 'móvil', width: 375, height: 812 }, { label: 'escritorio', width: 1280, height: 800 }]) {
  test.describe(`a ${viewport.label} (${viewport.width}px)`, () => {
    let context: BrowserContext;
    let page: Page;
    const consoleErrors: string[] = [];
    const failedRequests: string[] = [];

    test.beforeAll(async ({ browser }) => {
      context = await browser.newContext({ storageState: undefined, viewport: { width: viewport.width, height: viewport.height } });
      // 2H-09: un error que Angular registra mientras el documento se descarga (navegación completa) ya no se
      // puede inspeccionar desde fuera; el script guarda su origen en localStorage, que sobrevive a la navegación.
      await context.addInitScript(() => {
        const original = console.error.bind(console);
        console.error = (...args: unknown[]) => {
          try {
            const http = args.find((arg) => (arg as { name?: string } | null)?.name === 'HttpErrorResponse') as
              { status?: number; url?: string | null; error?: { code?: string } } | undefined;
            if (http) {
              const list = JSON.parse(localStorage.getItem('e2e-http-errors') ?? '[]') as string[];
              list.push(`${http.status} ${http.url ?? '(sin url)'} ${http.error?.code ?? ''} @${location.pathname}`.trim());
              localStorage.setItem('e2e-http-errors', JSON.stringify(list));
            }
          } catch { /* solo diagnóstico */ }
          original(...args);
        };
      });
      page = await context.newPage();
      // 2H-09: el texto de un error de Angular en WebKit es solo «ERROR <clase>»; se añade la URL y el estado
      // del HttpErrorResponse y las peticiones que el navegador abortó, para saber de dónde viene.
      page.on('console', (message) => {
        if (message.type() !== 'error') return;
        const index = consoleErrors.push(message.text()) - 1;
        void Promise.all(message.args().map((arg) => arg.evaluate((value: unknown) => {
          const error = value as { name?: string; status?: number; url?: string | null; message?: string } | null;
          return error && typeof error === 'object' && error.name === 'HttpErrorResponse'
            ? `${error.status} ${error.url ?? '(sin url)'}` : null;
        }).catch(() => null))).then((details) => {
          const http = details.filter(Boolean).join(', ');
          if (http) consoleErrors[index] = `${consoleErrors[index]} [${http}]`;
        });
      });
      page.on('requestfailed', (request) => {
        failedRequests.push(`${request.method()} ${new URL(request.url()).pathname} (${request.failure()?.errorText ?? 'sin motivo'})`);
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
      // Si desborda, el mensaje nombra los elementos más externos que salen del ancho (sin recorte de un ancestro).
      const culprits = overflow > 1 ? await page.evaluate(() => {
        const width = document.documentElement.clientWidth + 1;
        const clipped = (element: Element) => {
          for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
            if (getComputedStyle(node).overflowX !== 'visible') return true;
          }
          return false;
        };
        const outside = [...document.querySelectorAll('body *')].filter(element => element.getBoundingClientRect().right > width);
        return (outside.some(element => !clipped(element)) ? outside.filter(element => !clipped(element)) : outside)
          .slice(0, 6).map(element => `${element.tagName.toLowerCase()}.${[...element.classList].join('.')}[${Math.round(element.getBoundingClientRect().right)}/${width}]`);
      }) : [];
      expect(overflow, `la página no debe desplazarse en horizontal (${overflow}px): ${culprits.join(', ')}`).toBeLessThanOrEqual(1);
    }

    async function openMenuIfMobile(): Promise<void> {
      const menu = page.getByRole('button', { name: 'Abrir menú', exact: true })  // el menú de cuenta («Abrir menú de cuenta y empresa») es otro botón;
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

    test('no hubo errores de consola', async () => {
      // Un 401/403 de una consulta opcional lo enseña la pantalla; aquí se
      // busca lo que rompe: excepciones de Angular.
      const httpErrors = await page.evaluate(() => localStorage.getItem('e2e-http-errors') ?? '[]');
      expect(consoleErrors.filter((text) => /ERROR|TypeError|NG0/.test(text)),
        `errores HTTP registrados: ${httpErrors}; peticiones abortadas por el navegador: ${failedRequests.join('; ') || 'ninguna'}`).toEqual([]);
    });
  });
}

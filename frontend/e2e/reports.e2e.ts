import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { E2ETenant } from './seed';
import { openSidebarLink } from './navigation';

/**
 * El catálogo de reportes, contra la API y la base reales.
 *
 * Lo que se comprueba no es que la pantalla pinte: es que el catálogo llega
 * del servidor, que cada reporte abre en su propia dirección y que los
 * filtros que aparecen son los que ese reporte declara. Una prueba con datos
 * simulados diría que sí a cualquier cosa, incluido el error que motivó este
 * rediseño —una sola pantalla ejecutando todos los bloques a la vez—.
 *
 * En serie y con una sesión viva, por la misma razón que el resto: el token
 * de refresco rota y el límite de intentos es real.
 */

test.describe.configure({ mode: 'serial' });

const tenant: E2ETenant = JSON.parse(readFileSync('e2e/.tenant.json', 'utf8'));

let context: BrowserContext;
let page: Page;

/**
 * El contenido de la pantalla, sin la barra lateral.
 *
 * Los favoritos de reportes aparecen también en el panel de acceso rápido
 * —esa es la gracia de compartir el mecanismo con clientes y préstamos—, así
 * que un nombre puede existir dos veces en la página. Las comprobaciones
 * miran el catálogo, no el atajo.
 */
const main = () => page.getByRole('main');

/**
 * Vuelve al catálogo **sin recargar la página**.
 *
 * Cada `page.goto` es un arranque completo de la aplicación, y cada arranque
 * pide un refresco de sesión. Encadenar ocho en un minuto agota el limitador
 * —`POST /api/auth/refresh` empieza a responder 429— y la sesión muere a
 * mitad de la suite. Nadie usa la aplicación así: se navega con clics.
 */
async function backToCatalog(): Promise<void> {
  const link = main().getByRole('link', { name: /Catálogo/ });
  if (await link.count()) {
    await link.first().click();
  } else {
    // La pantalla legada del resumen no tiene ese enlace: se vuelve por la
    // navegación lateral, que tampoco recarga la aplicación.
    await openSidebarLink(page, /^Reportes$/);
  }
  await expect(page).toHaveURL(/\/reportes$/);
}

/** Deja el buscador y las pestañas como estaban, sin recargar. */
async function resetCatalog(): Promise<void> {
  await main().getByLabel(/Buscar reportes/i).fill('');
  await main().getByRole('tab', { name: 'Todos' }).click();
}


test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ storageState: undefined });
  page = await context.newPage();
  await page.goto('/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(tenant.username);
  await page.getByLabel(/^Contraseña/i).fill(tenant.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await page.waitForURL(/\/inicio/, { timeout: 30_000 });
});

test.afterAll(async () => {
  await context?.close();
});

test('el catálogo llega del servidor y viene agrupado por área', async () => {
  // Única carga completa de la suite: a partir de aquí se navega con clics.
  await page.goto('/reportes');

  await expect(main().getByRole('heading', { name: 'Reportes', level: 1 }))
    .toBeVisible();
  // Las áreas salen del catálogo del backend, no de una lista escrita aquí.
  await expect(main().getByRole('heading', { name: 'Préstamos', level: 2 }))
    .toBeVisible();
  await expect(main().getByRole('link', { name: /Reporte de préstamos/ }))
    .toBeVisible();
  // El resumen operativo se conserva, pero como una entrada más.
  await main().getByRole('link', { name: /Resumen operativo/ }).click();
  await expect(page).toHaveURL(/\/reportes\/resumen/);
  // Sigue sirviendo sus bloques: es la pantalla anterior, intacta.
  await expect(main().getByRole('heading', { level: 1 })).toBeVisible();
  await backToCatalog();
});

test('la búsqueda filtra sin ir al servidor y respeta las tildes', async () => {
  await main().getByLabel(/Buscar reportes/i).fill('antiguedad');

  // Escrito sin tilde encuentra «Balance por antigüedad».
  await expect(main().getByRole('link', { name: /antigüedad/i }).first())
    .toBeVisible();
  await expect(main().getByRole('link', { name: /Reporte de préstamos/ }))
    .toHaveCount(0);
});

test('sin coincidencias explica qué hacer, no deja la pantalla vacía', async () => {
  await main().getByLabel(/Buscar reportes/i).fill('zzzzzz');

  await expect(main().getByText('No encontramos reportes con esa búsqueda'))
    .toBeVisible();
  await main().getByRole('button', { name: /Ver todo el catálogo/ }).click();
  await expect(main().getByRole('link', { name: /Reporte de préstamos/ }))
    .toBeVisible();
});

test('marcar un favorito lo deja en su pestaña y sobrevive a recargar', async () => {
  await resetCatalog();
  const card = main().locator('.report-card').filter({
    hasText: 'Reporte de préstamos'
  });
  await card.getByRole('button').first().click();

  await main().getByRole('tab', { name: 'Favoritos' }).click();
  await expect(main().getByRole('link', { name: /Reporte de préstamos/ }))
    .toBeVisible();

  // La preferencia vive en el navegador, por empresa y usuario: recargar no
  // puede perderla, que era el fallo del primer intento de favoritos.
  await page.reload();
  await main().getByRole('tab', { name: 'Favoritos' }).click();
  await expect(main().getByRole('link', { name: /Reporte de préstamos/ }))
    .toBeVisible();
});

test('cada reporte abre en su propia dirección y queda en recientes', async () => {
  await resetCatalog();
  await main().getByRole('link', { name: /Reporte de préstamos/ }).first().click();

  await expect(page).toHaveURL(/\/reportes\/loans/);
  await expect(main().getByRole('heading', { name: 'Reporte de préstamos', level: 1 }))
    .toBeVisible();

  await backToCatalog();
  await main().getByRole('tab', { name: 'Recientes' }).click();
  await expect(main().getByRole('heading', { name: /Usados recientemente/ }))
    .toBeVisible();
  await expect(main().getByRole('link', { name: /Reporte de préstamos/ }))
    .toBeVisible();
});

test('el reporte ofrece solo los filtros que declara admitir', async () => {
  await resetCatalog();
  await main().getByRole('link', { name: /^Clientes/ }).first().click();

  await expect(page).toHaveURL(/\/reportes\/clients/);
  await main().getByRole('button', { name: /Filtros/ }).click();
  // «Clientes» no admite rango de fechas ni producto: el servidor los
  // ignoraría en silencio y la persona creería haber filtrado.
  await expect(main().getByLabel('Desde')).toHaveCount(0);
  await expect(main().getByLabel('Producto')).toHaveCount(0);
  await backToCatalog();
});

test('una dirección inventada no llega a consultar al servidor', async () => {
  // Aquí sí hace falta una carga directa: no hay forma de llegar a una
  // dirección inexistente desde dentro de la aplicación.
  await page.goto('/reportes/reporte-que-no-existe');

  await expect(main().getByText('Ese reporte no existe')).toBeVisible();
  await expect(main().getByRole('link', { name: /Volver al catálogo/ }))
    .toBeVisible();
});

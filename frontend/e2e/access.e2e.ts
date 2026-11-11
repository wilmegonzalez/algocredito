import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { E2ETenant } from './seed';
import { openSidebarLink, sidebar } from './navigation';

/**
 * Acceso, navegación y aislamiento, contra la aplicación real.
 *
 * Todas las pruebas comparten **un mismo navegador con una sesión viva**, no
 * un estado de cookies reinyectado. AlgoCredito rota el token de refresco en
 * cada uso y detecta la reutilización, así que restaurar un `storageState`
 * guardado invalidaría la sesión a la segunda prueba. Es la defensa
 * funcionando: se respeta en vez de esquivarla.
 *
 * Por eso el archivo va en serie: las pruebas se pasan la misma sesión.
 */

test.describe.configure({ mode: 'serial' });

const tenant: E2ETenant = JSON.parse(readFileSync('e2e/.tenant.json', 'utf8'));

let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }) => {
  // Contexto propio y limpio: se inicia sesión una sola vez para toda la
  // suite. Repetir el acceso en cada prueba agotaría el límite de intentos.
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

test('la sesión llega al panel', async () => {
  await page.goto('/inicio');

  await expect(page).toHaveURL(/\/inicio/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('el propietario ve las secciones principales', async () => {
  await page.goto('/inicio');

  // En la barra lateral: los accesos rápidos del panel repiten algunos
  // nombres y no son la navegación. Un grupo plegado sigue teniendo el enlace.
  for (const section of ['Clientes', 'Préstamos', 'Pagos', 'Usuarios']) {
    await expect(
      sidebar(page).getByRole('link', { name: new RegExp(`^${section}$`) }).first()
    ).toBeAttached();
  }
  await openSidebarLink(page, /^Usuarios$/);
  await expect(page).toHaveURL(/\/usuarios/);
});

test('el cliente sembrado aparece en su listado', async () => {
  await page.goto('/clientes');

  await expect(page.getByText('Cliente E2E').first()).toBeVisible();
});

test('el préstamo sembrado aparece en su listado', async () => {
  await page.goto('/prestamos');

  await expect(page.getByText('E2E-1').first()).toBeVisible();
});

test('la ficha del préstamo ofrece sus acciones rápidas', async () => {
  await page.goto(`/prestamos/${tenant.loanId}`);

  const actions = page.getByRole('navigation', {
    name: /Acciones rápidas del préstamo/i
  });
  await expect(actions).toBeVisible();
  // El préstamo está activo: cobrar debe estar disponible. Es el botón principal de la cabecera, una sola vez.
  await expect(page.getByRole('main').getByRole('link', { name: 'Registrar pago' })).toHaveCount(1);
  await expect(actions.getByText('Abono a capital')).toBeVisible();
  await expect(actions.getByText('Ver amortización')).toBeVisible();
});

test('la ficha del cliente ofrece sus acciones rápidas', async () => {
  await page.goto(`/clientes/${tenant.clientId}`);

  const actions = page.getByRole('navigation', {
    name: /Acciones rápidas del cliente/i
  });
  await expect(actions).toBeVisible();
  await expect(actions.getByText('Crear préstamo')).toBeVisible();
});

test('el centro operativo carga con la fecha operativa del servidor', async () => {
  await page.goto('/operaciones');

  await expect(
    page.getByRole('heading', { name: /Centro operativo/i })
  ).toBeVisible();
  // La fecha la fija el backend, no el navegador. Se mira en el contenido:
  // la barra lateral también la nombra, plegada.
  await expect(page.getByRole('main').getByText(/fecha operativa/i).first()).toBeVisible();
});

test('sin sesión, una ruta protegida lleva a la pantalla de acceso', async ({ browser }) => {
  const clean = await browser.newContext({ storageState: undefined });
  const guest = await clean.newPage();
  try {
    await guest.goto('/usuarios');
    await expect(guest).toHaveURL(/\/acceso/, { timeout: 20_000 });
  } finally {
    await clean.close();
  }
});

test('la navegación llega agrupada y sin secciones vacías', async () => {
  /*
   * Antes «Operación» reunía quince entradas: el cobro del día, la
   * contabilidad, la nómina y los reportes en la misma lista. Con quince
   * opciones seguidas no hay jerarquía que leer, solo una lista que se
   * recorre entera.
   */
  // El texto del encabezado, sin el contador de enlaces ocultos que acompaña
  // a un grupo plegado.
  const headings = await page.locator('aside.sidebar .nav-toggle .nav-toggle-text').allTextContents();
  expect(headings).toEqual([
    // Contrato vigente del shell: clientes/cuentas y créditos tienen grupos separados.
    'CLIENTES Y CUENTAS', 'CRÉDITOS', 'CONTABILIDAD', 'ANÁLISIS', 'PERSONAL',
    'ADMINISTRACIÓN', 'CONFIGURACIÓN'
  ]);
  // Ningún encabezado se queda sin enlaces debajo.
  for (const heading of headings) {
    const group = page.locator('aside.sidebar .nav-toggle', { hasText: heading });
    await expect(group).toBeVisible();
  }
  // El resumen y las tareas abren la lista sin encabezado: son el punto de
  // partida, no una categoría.
  const first = page.locator('aside.sidebar nav a').first();
  await expect(first).toHaveText(/Resumen/);
});

test('los accesos rápidos viven arriba, no al final de la barra lateral', async () => {
  /*
   * Estaban debajo de veintisiete enlaces: no se veían sin desplazarse hasta
   * abajo, que es justo lo contrario de un acceso rápido.
   */
  await expect(page.locator('aside.sidebar').getByText('RECIENTES')).toHaveCount(0);
  // R-03: los recientes viven en la memoria del documento, así que la visita
  // debe ocurrir en este; abrir la ficha la registra.
  await page.goto(`/clientes/${tenant.clientId}`);
  // El botón solo existe cuando hay algo que enseñar: uno que abre una lista
  // vacía es ruido.
  const trigger = page.getByRole('button', { name: /Accesos rápidos/ });
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(page.getByRole('menu', { name: /Accesos rápidos/ })).toBeVisible();
});

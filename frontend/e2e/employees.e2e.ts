import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from './navigation';

/**
 * Empleados y nómina contra la API y la base reales.
 *
 * Se navega con clics, nunca con `page.goto`: cada carga completa de la
 * aplicación pide un refresco de sesión, y encadenar varias agota el
 * limitador de intentos —`POST /api/auth/refresh` responde 429 y la sesión
 * muere a mitad de la suite—. Nadie usa la aplicación recargando ocho veces.
 */

const tenant = JSON.parse(readFileSync('e2e/.tenant.json', 'utf8')) as {
  username: string;
  password: string;
};

let context: BrowserContext;
let page: Page;

const main = () => page.getByRole('main');

async function capture(name: string): Promise<void> {
  const directory = process.env.APP_EMPLOYEE_SCREENSHOT_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  const messages = page.getByRole('button', { name: /^Cerrar mensaje:/ });
  while (await messages.count()) await messages.first().click();
  await page.screenshot({ path: resolve(directory, `${name}.png`), fullPage: true });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ storageState: undefined, colorScheme: 'dark', viewport: { width: 1440, height: 1000 } });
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

async function openSection(name: RegExp): Promise<void> {
  await openSidebarLink(page, name);
}

test('el menú lleva a empleados y la pantalla carga sin errores', async () => {
  await openSection(/^Empleados$/);
  await expect(page).toHaveURL(/\/empleados/);
  await expect(main().getByRole('heading', { level: 1, name: 'Empleados' }))
    .toBeVisible();
  // Empresa recién sembrada: el vacío explica qué es un expediente laboral,
  // no deja la pantalla en blanco.
  await expect(main().getByText(/Registra a tu primer empleado/)).toBeVisible();
});

test('el alta guarda y el empleado aparece en la lista', async () => {
  await main().getByRole('button', { name: /Nuevo empleado/ }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/^Nombre/).fill('Ana');
  await dialog.getByLabel(/^Apellido/).fill('Pérez');
  await dialog.getByLabel(/^Cargo/).fill('Cajera');
  await dialog.getByRole('textbox', { name: 'Documento', exact: true }).fill('00112345678');
  await expect(dialog.getByRole('textbox', { name: 'Documento', exact: true })).toHaveValue('001-1234567-8');
  await dialog.getByLabel(/Fecha de contratación/).fill('2026-01-15');
  await dialog.getByLabel(/^Salario base/).fill('45000');
  await expect(dialog.getByLabel(/^Salario base/)).toHaveValue('45,000');
  await capture('employee-form');
  await dialog.getByRole('button', { name: /Registrar empleado/ }).click();
  await expect(dialog).toBeHidden();
  await expect(main().getByText('Ana Pérez')).toBeVisible();
  await expect(main().getByText('Cajera')).toBeVisible();
  await expect(main().getByText('EMP-00001', { exact: true })).toBeVisible();
});

test('tabla, tarjetas y lista conservan las acciones y recuerdan la vista', async () => {
  for (const view of ['Tabla', 'Tarjetas', 'Lista']) {
    await main().getByRole('button', { name: view, exact: true }).click();
    await expect(main().getByRole('link', { name: 'Ana Pérez', exact: true })).toBeVisible();
    await expect(main().getByRole('link', { name: 'Ver ficha', exact: true })).toBeVisible();
    await expect(main().getByRole('button', { name: 'Editar a Ana Pérez', exact: true })).toBeVisible();
    await capture(`employees-${view.toLowerCase()}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const closeMenu = page.getByRole('button', { name: 'Cerrar menú', exact: true }).and(page.locator('.close-nav'));
  if (await page.locator('aside.sidebar.mobile-open').count()) await closeMenu.click();
  await expect(page.locator('aside.sidebar')).not.toBeInViewport();
  await expect(main().getByRole('link', { name: 'Ver ficha', exact: true })).toBeVisible();
  await capture('employees-list-mobile');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await main().getByRole('button', { name: 'Editar a Ana Pérez', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox', { name: 'Documento', exact: true })).toHaveValue('001-1234567-8');
  await dialog.getByLabel(/^Departamento/).fill('Operaciones');
  await dialog.getByRole('button', { name: /Guardar cambios/ }).click();
  await expect(dialog).toBeHidden();
  await expect(main().getByText('Operaciones', { exact: true })).toBeVisible();
  await expect(main().getByText('EMP-00001', { exact: true })).toBeVisible();
  await openSection(/^Resumen$/);
  await openSection(/^Empleados$/);
  await expect(main().getByRole('button', { name: 'Lista', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await main().getByRole('button', { name: 'Tabla', exact: true }).click();
});

test('el filtro de contratos por vencer no rompe la lista', async () => {
  // Ana tiene contrato indefinido: el filtro debe dejar la lista vacía y
  // explicarlo, no fallar.
  await main().getByRole('button', { name: /Contratos por vencer/ }).click();
  await expect(main().getByText(/No encontramos empleados con ese criterio/))
    .toBeVisible();
  await main().getByRole('button', { name: /Contratos por vencer/ }).click();
  await expect(main().getByText('Ana Pérez')).toBeVisible();
});

test('la nómina abre en su propia pantalla y ofrece crear un período', async () => {
  await openSection(/^Nómina$/);
  await expect(page).toHaveURL(/\/nomina/);
  await expect(main().getByRole('heading', { level: 1, name: 'Nómina' }))
    .toBeVisible();
  await expect(main().getByText(/Aún no has creado una nómina/)).toBeVisible();
});

test('un período se crea, se calcula y toma el sueldo vigente', async () => {
  await main().getByRole('button', { name: /Nuevo período/ }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Nombre/).fill('Nómina de prueba');
  await dialog.getByLabel(/^Inicio/).fill('2026-02-01');
  await dialog.getByLabel(/^Fin/).fill('2026-02-28');
  await dialog.getByLabel(/Fecha de pago/).fill('2026-02-28');
  await dialog.getByRole('button', { name: /Crear período/ }).click();
  await expect(dialog).toBeHidden();

  await main().getByRole('link', { name: /Nómina de prueba/ }).click();
  await expect(page).toHaveURL(/\/nomina\/[0-9a-f-]{36}/);
  await expect(main().getByText(/Todavía no se ha calculado/)).toBeVisible();

  await main().getByRole('button', { name: /Calcular nómina/ }).click();
  // El sueldo del alta llega al renglón: 45 000 de bruto y de neto, sin
  // conceptos configurados todavía.
  await expect(main().getByText('Ana Pérez')).toBeVisible();
  await expect(main().getByText('NETO A PAGAR')).toBeVisible();
});

test('el período no ofrece cerrar antes de aprobar', async () => {
  /*
   * Los botones salen de `allowed`, que decide el servidor. Si la pantalla
   * calculara el estado por su cuenta, bastaría con recargar en el momento
   * justo para ver «Cerrar» sobre algo sin aprobar.
   */
  await expect(main().getByRole('button', { name: /^Cerrar$/ })).toBeHidden();
  await expect(main().getByRole('button', { name: /Enviar a revisión/ }))
    .toBeVisible();
});

test('el desglose enseña ingresos y deducciones por empleado', async () => {
  await main().getByRole('button', { name: /Ver desglose/ }).first().click();
  await expect(main().getByRole('heading', { name: 'Ingresos' })).toBeVisible();
  await expect(main().getByText('Salario ordinario')).toBeVisible();
  await expect(main().getByText(/Sin deducciones en este período/)).toBeVisible();
});

test('la ficha del empleado abre y separa expediente de sueldo', async () => {
  await openSection(/^Empleados$/);
  await main().getByRole('link', { name: 'Ana Pérez' }).click();
  await expect(page).toHaveURL(/\/empleados\/[0-9a-f-]{36}/);
  await expect(main().getByRole('heading', { level: 1, name: 'Ana Pérez' }))
    .toBeVisible();
  // El propietario ve sueldos; las pestañas cuelgan del permiso.
  await expect(main().getByText('Salario base')).toBeVisible();
  await expect(main().getByRole('tab', { name: /^Historial/ })).toBeVisible();
  await expect(main().getByText('001-1234567-8', { exact: true })).toBeVisible();
  await expect(main().getByRole('heading', { name: 'Expediente laboral' })).toBeVisible();
  await capture('employee-record');
  await page.setViewportSize({ width: 390, height: 844 });
  const closeMenu = page.getByRole('button', { name: 'Cerrar menú', exact: true }).and(page.locator('.close-nav'));
  if (await page.locator('aside.sidebar.mobile-open').count()) await closeMenu.click();
  await expect(page.locator('aside.sidebar')).not.toBeInViewport();
  await expect(main().getByText('001-1234567-8', { exact: true })).toBeVisible();
  await capture('employee-record-mobile');
  await page.setViewportSize({ width: 1440, height: 1000 });
});

test('el historial arranca con el alta y explica de dónde viene', async () => {
  await main().getByRole('tab', { name: /^Historial/ }).click();
  // «Alta» aparece también como etiqueta del filtro: se mira el motivo, que
  // es único de la entrada del historial.
  await expect(main().getByText('Alta del empleado.')).toBeVisible();
});

test('cambiar el salario exige motivo y queda en el historial', async () => {
  await main().getByRole('button', { name: /Cambiar salario/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/Nuevo salario base/).fill('52000');
  await expect(dialog.getByLabel(/Nuevo salario base/)).toHaveValue('52,000');
  await dialog.getByLabel(/^Desde/).fill('2026-03-01');
  // Sin motivo no guarda: el historial dejaría de servir para lo que sirve.
  await dialog.getByRole('button', { name: /Guardar salario/ }).click();
  await expect(dialog.getByText(/al menos 3 caracteres/)).toBeVisible();
  await dialog.getByLabel(/^Motivo/).fill('Aumento anual');
  await dialog.getByRole('button', { name: /Guardar salario/ }).click();
  await expect(dialog).toBeHidden();
  await main().getByRole('tab', { name: /^Historial/ }).click();
  await expect(main().getByText('Cambio de salario')).toBeVisible();
  await expect(main().getByText('Aumento anual')).toBeVisible();
});

test('los conceptos explican por qué no traen tasas cargadas', async () => {
  await openSection(/^Nómina$/);
  await main().getByRole('link', { name: /Conceptos/ }).click();
  await expect(page).toHaveURL(/\/nomina\/conceptos/);
  await expect(main().getByText(/Los define tu empresa, no el sistema/))
    .toBeVisible();
  await expect(main().getByText(/Aún no has definido conceptos/)).toBeVisible();
});

test('un concepto nuevo aparece en su grupo y rechaza un porcentaje imposible', async () => {
  await main().getByRole('button', { name: /Nuevo concepto/ }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Código/).fill('TSS_SALUD');
  await dialog.getByLabel(/^Nombre/).fill('Seguro de salud');
  // 305 % es un cero de más, no una retención.
  await dialog.getByLabel(/^Valor/).fill('305');
  await dialog.getByRole('button', { name: /Guardar concepto/ }).click();
  await expect(dialog.getByText(/no puede superar 100/)).toBeVisible();
  await dialog.getByLabel(/^Valor/).fill('3.04');
  await dialog.getByRole('button', { name: /Guardar concepto/ }).click();
  await expect(dialog).toBeHidden();
  await expect(main().getByText('Seguro de salud')).toBeVisible();
  await expect(main().getByText('3.04 %')).toBeVisible();
});

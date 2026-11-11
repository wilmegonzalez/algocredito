import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { poolOptions, type E2ETenant } from '../seed';

/**
 * Editor de roles: con cualquier alto de ventana, el último grupo de permisos y el último permiso deben poder verse
 * y marcarse sin quedar bajo el pie del diálogo. Y los selectores que guardan al cambiar dentro de una fila se leen
 * como texto en reposo y como campo al pasar o enfocar. Capturas con ROLE_EDITOR_DIR.
 */
test.describe.configure({ mode: 'serial' });
const tenant: E2ETenant = JSON.parse(readFileSync('e2e/.tenant.json', 'utf8'));
const out = process.env['ROLE_EDITOR_DIR'];
const stage = process.env['ROLE_EDITOR_STAGE'] ?? 'after';
const SIZES = [[1440, 900], [1280, 720], [1024, 768], [768, 1024], [390, 844]] as const;
let page: Page;

async function shot(name: string, target?: string) {
  if (!out) return;
  mkdirSync(out, { recursive: true });
  const path = `${out}/${stage}-${test.info().project.name}-${name}.png`;
  if (target) await page.locator(target).first().screenshot({ path, animations: 'disabled' });
  else await page.screenshot({ path, animations: 'disabled' });
}

test.beforeAll(async ({ browser }) => {
  // Un miembro que no es propietario: «Horario de acceso» solo ofrece selector para ellos.
  const pool = new pg.Pool({ ...poolOptions(), max: 1 });
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant.tenantId]);
      const id = randomUUID();
      // Un rol editable con algunos permisos; el editor lo muestra como cualquier rol de la empresa.
      const role = await client.query(`INSERT INTO roles (tenant_id, code, name, description, permissions, is_system, is_owner)
        VALUES ($1,$2,'Cajera de prueba','Rol de la prueba del editor',ARRAY['dashboard.view','clients.view','loans.view']::text[],false,false)
        RETURNING id`, [tenant.tenantId, `CAJERA_${id.slice(0, 6).toUpperCase()}`]);
      await client.query("INSERT INTO users (id, name, username, email, password_hash) VALUES ($1,'Cajera Horario',$2,$3,'integration-test')",
        [id, `rh-${id.slice(0, 8)}`, `rh-${id.slice(0, 8)}@example.test`]);
      await client.query("INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'CUSTOM',$3)", [tenant.tenantId, id, role.rows[0].id]);
      await client.query('COMMIT');
    } finally { client.release(); }
  } finally { await pool.end(); }
  page = await (await browser.newContext({ storageState: undefined })).newPage();
  page.setDefaultTimeout(10_000);
  await page.goto('/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(tenant.username);
  await page.getByLabel(/^Contraseña/i).fill(tenant.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await page.waitForURL(/\/inicio/, { timeout: 30_000 });
});

/** Lleva al final cada zona con desplazamiento del diálogo y mide si el último elemento queda a la vista. */
async function lastVisible(dialog: string, target: string) {
  return page.evaluate(([dialogSelector, selector]) => {
    const modal = document.querySelector<HTMLElement>(dialogSelector)!;
    const element = [...modal.querySelectorAll<HTMLElement>(selector)].pop()!;
    for (let node = element.parentElement; node && node !== modal.parentElement; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)) node.scrollTop = node.scrollHeight;
    }
    const box = element.getBoundingClientRect();
    const footer = modal.querySelector<HTMLElement>('.modal-actions')!.getBoundingClientRect();
    const frame = modal.getBoundingClientRect();
    // Visible = dentro del diálogo, por encima del pie y dentro de cada contenedor que recorta.
    let clipBottom = Math.min(footer.top, frame.bottom, window.innerHeight);
    for (let node = element.parentElement; node && node !== modal; node = node.parentElement) {
      if (getComputedStyle(node).overflowY !== 'visible') clipBottom = Math.min(clipBottom, node.getBoundingClientRect().bottom);
    }
    return { text: element.textContent?.trim().replace(/\s+/g, ' ').slice(0, 60), bottom: Math.round(box.bottom), clipBottom: Math.round(clipBottom) };
  }, [dialog, target] as const);
}

for (const [width, height] of SIZES) {
  test(`${width}×${height}: el último grupo y el último permiso se alcanzan`, async () => {
    await page.setViewportSize({ width, height });
    await page.goto('/roles');
    const actions = page.locator('.role-card').filter({has: page.getByText('Cajera de prueba', {exact: true})}).getByRole('button', {name: /Acciones de/});
    await actions.scrollIntoViewIfNeeded();
    // Esperar el scroll de Playwright: el menú se cierra deliberadamente al desplazar el viewport.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await actions.click();
    await page.getByRole('menuitem', { name: 'Editar permisos', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Editar rol/ });
    await expect(dialog).toBeVisible();
    const group = await lastVisible('.role-modal', '.group-nav button');
    const permission = await lastVisible('.role-modal', '.permission-option');
    await shot(`${width}x${height}-editor`);
    console.log(`ROLE-EDITOR ${stage} ${width}×${height}: grupo «${group.text}» ${group.bottom}/${group.clipBottom} · permiso «${permission.text}» ${permission.bottom}/${permission.clipBottom}`);
    if (stage === 'before') return;
    expect(group.bottom, `último grupo «${group.text}» bajo el pie`).toBeLessThanOrEqual(group.clipBottom + 1);
    expect(permission.bottom, `último permiso «${permission.text}» bajo el pie`).toBeLessThanOrEqual(permission.clipBottom + 1);

    // Y se puede usar: abrir el último grupo y marcar o desmarcar su último permiso.
    await dialog.locator('.group-nav button').last().click();
    const option = dialog.locator('.permission-option input[type="checkbox"]:not([disabled])').last();
    const before = await option.isChecked();
    await option.click();
    await expect(option).toBeChecked({ checked: !before });
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await page.getByRole('button', { name: /Salir sin guardar|Descartar/ }).first().click({ timeout: 2_000 }).catch(() => undefined);
    await expect(dialog).toHaveCount(0);
  });
}

test('selectores por fila: texto en reposo, campo al pasar o enfocar', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const [route, selector] of [['/clientes', 'select.assignment-select'], ['/horarios-acceso', 'td select']] as const) {
    await page.goto(route);
    await page.waitForLoadState('networkidle');
    if (route === '/clientes') await page.getByRole('button', { name: /Tabla/ }).first().click({ timeout: 5_000 }).catch(() => undefined);
    const select = page.locator(selector).first();
    await expect(select, `${route}: hay un selector por fila`).toBeVisible();
    const rest = await select.evaluate((element) => getComputedStyle(element).borderTopColor);
    await shot(`${route.slice(1)}-reposo`, 'main');
    if (stage === 'before') { console.log(`ROW-SELECT before ${route}: borde en reposo ${rest}`); continue; }
    expect(rest, `${route}: sin borde visible en reposo`).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    await select.hover();
    await expect.poll(() => select.evaluate((element) => getComputedStyle(element).borderTopColor)).not.toMatch(/rgba\(0, 0, 0, 0\)/);
    await page.mouse.move(0, 0);
    await select.focus();
    // Con teclado, para que aplique :focus-visible como al tabular de verdad.
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(select).toBeFocused();
    await expect.poll(() => select.evaluate((element) => getComputedStyle(element).borderTopColor)).not.toMatch(/rgba\(0, 0, 0, 0\)/);
  }
});

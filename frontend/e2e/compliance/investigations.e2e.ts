import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('C5: alerta, expediente, nota y bloqueo sin procedimiento', async ({ page }, info) => {
  page.setDefaultTimeout(12_000);
  test.skip(process.env.C5_UI_E2E !== '1', 'Requiere C5_UI_E2E=1 y esquema 202 desechable');
  const fixture = JSON.parse(readFileSync(resolve(process.env.ONBOARDING_E2E_WORK!, 'ready.json'), 'utf8'));
  const account = fixture.accounts[process.env.COMPLIANCE_SPLIT_UI_E2E === '1' ? `c5-${info.project.name}` : info.project.name];
  const login = async (target: Page, credentials:{username:string;password:string}) => {
    await target.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await target.goto(`${fixture.uiOrigin}/acceso`);
    await target.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
    await target.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
    await target.getByRole('button',{name:/Iniciar sesión/i}).click();
    await expect(target).not.toHaveURL(/\/acceso(?:\?|$)/);
  };
  await login(page,account.compliance.reviewer);
  await page.goto(`${fixture.uiOrigin}/cumplimiento/investigaciones`);
  await expect(page.getByRole('heading',{name:'Bandeja de alertas'})).toBeVisible();
  await page.getByRole('button',{name:'Ver hallazgo',exact:true}).click();
  await expect(page.getByText(/Coincidencia sintética de prueba/)).toBeVisible();
  await page.getByRole('button',{name:'Cerrar detalle del hallazgo'}).click();

  await page.getByRole('combobox',{name:'Estado',exact:true}).selectOption('REFERRED');
  await page.getByRole('button',{name:'Aplicar filtros'}).click();
  await expect(page.getByRole('heading',{name:'Sin alertas para estos filtros'})).toBeVisible();
  await page.getByRole('combobox',{name:'Estado',exact:true}).selectOption('');
  await page.getByRole('button',{name:'Aplicar filtros'}).click();
  await page.getByRole('button',{name:'Gestionar alerta',exact:true}).click();
  await page.getByRole('combobox',{name:'Expediente',exact:true}).selectOption('new');
  await page.getByLabel('Título del expediente').fill('Investigación sintética');
  await page.getByRole('textbox',{name:'Justificación',exact:true}).fill('Antecedentes de un hallazgo sintético.');
  await page.getByRole('button',{name:'Guardar alerta'}).click();
  await expect(page.getByRole('heading',{name:'Investigación sintética'})).toBeVisible();
  await expect(page.getByText(/aún no tiene un procedimiento vigente/)).toBeVisible();
  await expect(page.getByRole('option',{name:'Proponer decisión'})).toHaveCount(0);
  await page.getByRole('combobox',{name:'Acción',exact:true}).selectOption('NOTE');
  await page.getByRole('textbox',{name:'Nota',exact:true}).fill('Nota de seguimiento del expediente.');
  await page.getByRole('button',{name:'Registrar acción'}).click();
  await expect(page.getByText('Nota de seguimiento del expediente.')).toBeVisible();

  const evidence = page.getByRole('region',{name:'Evidencias de la investigación'});
  await evidence.getByRole('textbox',{name:'Descripción'}).fill('Evidencia PNG de prueba');
  await evidence.getByLabel('Archivo (PDF, PNG o JPEG)').setInputFiles({
    name:'respaldo-sintetico.png',mimeType:'image/png',
    buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jG9sAAAAASUVORK5CYII=','base64')
  });
  await evidence.getByRole('button',{name:'Adjuntar evidencia'}).click();
  await expect(evidence.getByText('Evidencia PNG de prueba',{exact:true})).toBeVisible();
  const download = page.waitForResponse(response => response.url().includes('/evidence/INVESTIGATION/') &&
    response.url().includes('/content?download=1'));
  await evidence.getByRole('button',{name:'Descargar Evidencia PNG de prueba'}).click();
  const file = await download;
  expect(file.ok()).toBe(true);
  expect(file.headers()['content-type']).toContain('image/png');
  await expect(page.getByText('Evidencia descargada',{exact:true})).toBeVisible();

  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

  const owner = await page.context().browser()!.newPage();
  try {
    await login(owner,account);
    await owner.goto(`${fixture.uiOrigin}/cumplimiento/investigaciones`);
    await expect(owner.getByRole('heading',{name:'Bandeja de alertas'})).toHaveCount(0);
    await expect(owner.getByRole('link',{name:'Alertas e investigaciones'})).toHaveCount(0);
  } finally { await owner.close(); }
});

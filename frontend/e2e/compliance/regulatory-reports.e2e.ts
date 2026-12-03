import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('C6 prepara y somete un ROS; Owner excluido y RTE condicionado',async({page},info)=>{
  test.skip(process.env.C6_UI_E2E!=='1','Usa el arnés desechable C6.');
  page.setDefaultTimeout(12_000);
  const fixture=JSON.parse(readFileSync(resolve(process.env.ONBOARDING_E2E_WORK!,'ready.json'),'utf8'));
  const account=fixture.accounts[process.env.COMPLIANCE_SPLIT_UI_E2E === '1' ? `c6-${info.project.name}` : info.project.name];
  const login=async(target:Page,credentials:{username:string;password:string})=>{
    await target.route('**/*',request=>new URL(request.request().url()).hostname==='127.0.0.1'?request.continue():request.abort());
    await target.goto(`${fixture.uiOrigin}/acceso`);
    await target.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
    await target.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
    await target.getByRole('button',{name:/Iniciar sesión/i}).click();
    await expect(target).not.toHaveURL(/\/acceso(?:\?|$)/);
  };
  await login(page,account.compliance.reviewer);
  await page.goto(`${fixture.uiOrigin}/cumplimiento/reportes-regulatorios`);
  await expect(page.getByRole('heading',{name:'Reportes ROS'})).toBeVisible();
  await page.getByRole('tab',{name:'Transacciones en efectivo'}).click();
  await expect(page.getByText(/Aprueba un procedimiento aplicable/)).toBeVisible();
  await page.getByRole('tab',{name:'Operaciones sospechosas'}).click();
  await page.getByRole('button',{name:'Preparar reporte'}).click();
  await page.getByRole('combobox',{name:'Investigación escalada'}).selectOption({label:'Investigación para ROS de prueba'});
  await page.getByLabel('Fecha de la operación realizada o intentada').fill('2026-01-02');
  await page.getByRole('textbox',{name:'Conclusión',exact:true}).fill('Conclusión confidencial sintética.');
  await page.getByRole('textbox',{name:'Motivo',exact:true}).fill('Evaluación operativa simulada.');
  await page.getByRole('button',{name:'Guardar borrador'}).click();
  await expect(page.getByRole('heading',{name:'Expediente ROS'})).toBeVisible();
  await expect(page.getByText('Conclusión confidencial sintética.')).toBeVisible();
  await page.getByRole('combobox',{name:'Acción'}).selectOption('SUBMIT');
  await page.getByRole('textbox',{name:'Motivo de la acción'}).fill('Envío sintético a revisión independiente.');
  await page.getByRole('button',{name:'Registrar acción'}).click();
  await expect(page.getByRole('region',{name:'Expediente ROS'}).getByText('En revisión',{exact:true})).toBeVisible();
  await expect(page.getByRole('option',{name:'Aprobar internamente'})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);

  const owner=await page.context().browser()!.newPage();
  try{
    await login(owner,account);
    await owner.goto(`${fixture.uiOrigin}/cumplimiento/reportes-regulatorios`);
    await expect(owner.getByRole('heading',{name:'Reportes ROS'})).toHaveCount(0);
    await expect(owner.getByRole('link',{name:'Reportes regulatorios'})).toHaveCount(0);
  }finally{await owner.close();}
});

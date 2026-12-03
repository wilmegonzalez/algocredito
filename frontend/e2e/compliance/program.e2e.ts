import { expect,test,type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('C7: plan anual, calendario, informe para Owner y permisos separados',async({page},info)=>{
  test.skip(process.env.C7_UI_E2E!=='1','Requiere semilla del programa.');
  page.setDefaultTimeout(12_000);
  const fixture=JSON.parse(readFileSync(resolve(process.env.ONBOARDING_E2E_WORK!,'ready.json'),'utf8'));
  const account=fixture.accounts[process.env.COMPLIANCE_SPLIT_UI_E2E === '1' ? `c7-${info.project.name}` : info.project.name];
  const url=`${fixture.uiOrigin}/cumplimiento/programa-anual`;
  const signIn=async(target:Page,credentials:{username:string;password:string})=>{
    await target.route('**/*',request=>new URL(request.request().url()).hostname==='127.0.0.1'?request.continue():request.abort());
    await target.goto(`${fixture.uiOrigin}/acceso`);
    await target.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
    await target.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
    await target.getByRole('button',{name:/Iniciar sesión/i}).click();
    await expect(target).not.toHaveURL(/\/acceso(?:\?|$)/);
  };
  await signIn(page,account.compliance.reviewer);
  await page.goto(url);
  await page.getByRole('button',{name:'Nuevo registro'}).click();
  await page.getByRole('textbox',{name:'Título',exact:true}).fill('Programa anual sintético');
  await page.getByRole('textbox',{name:'Objetivos',exact:true}).fill('Preparar actividades de gobierno sintéticas.');
  await page.getByRole('combobox',{name:'Responsable',exact:true}).selectOption({label:'Revisora de cumplimiento'});
  const year=await page.getByRole('spinbutton',{name:'Año'}).inputValue();
  await page.getByLabel('Vencimiento',{exact:true}).fill(`${year}-12-31`);
  await page.getByRole('textbox',{name:'Motivo',exact:true}).fill('Creación de un programa de prueba.');
  await page.getByRole('button',{name:'Guardar borrador'}).click();
  const record=page.getByRole('region',{name:'Programa anual sintético'});
  await expect(record.getByText('Borrador',{exact:true}).first()).toBeVisible();
  const evidence=record.getByRole('region',{name:'Evidencias de el registro del programa'});
  await evidence.getByRole('textbox',{name:'Descripción'}).fill('Respaldo del plan');
  await evidence.getByLabel('Archivo (PDF, PNG o JPEG)').setInputFiles({
    name:'respaldo.png',mimeType:'image/png',
    buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jG9sAAAAASUVORK5CYII=','base64')
  });
  await evidence.getByRole('button',{name:'Adjuntar evidencia'}).click();
  await expect(evidence.getByText('Respaldo del plan',{exact:true})).toBeVisible();
  await record.getByRole('combobox',{name:'Acción'}).selectOption('SUBMIT');
  await record.getByRole('textbox',{name:'Motivo de la acción'}).fill('Enviar a revisión independiente.');
  await record.getByRole('button',{name:'Registrar acción'}).click();
  await expect(record.getByLabel('Estado: En revisión', { exact: true })).toHaveText('En revisión');
  await expect(record.getByRole('option',{name:'Validar'})).toHaveCount(0);
  await page.getByRole('tab',{name:'Calendario',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Calendario de cumplimiento'})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Programa anual sintético'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);

  const owner=await page.context().browser()!.newPage();
  try{
    await signIn(owner,account);
    await owner.goto(url);
    await expect(owner.getByRole('button',{name:'Nuevo registro'})).toHaveCount(0);
    await owner.getByRole('tab',{name:'Informe de gestión'}).click();
    await expect(owner.getByText('Programa anual · En revisión',{exact:true})).toBeVisible();
    await expect(owner.getByRole('button',{name:'Descargar índice de evidencias'})).toHaveCount(0);
    await expect(owner.getByText('Respaldo del plan')).toHaveCount(0);
  }finally{await owner.close();}
});

import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { dirname,resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';

const work = process.env['ONBOARDING_E2E_WORK'];
const databaseUrl = process.env['APP_E2E_DISPOSABLE_DATABASE_URL'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.') || !databaseUrl
    || new URL(databaseUrl).hostname !== '127.0.0.1' || !databaseUrl.endsWith('/onboarding_e2e_test')) {
  throw new Error('La prueba necesita PostgreSQL desechable en loopback.');
}
const fixture = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { tenantId: string; username: string; password: string }>;
};

async function login(page: Page, username: string, password: string) {
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto(fixture.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  const [response] = await Promise.all([
    page.waitForResponse(value => value.url().endsWith('/api/auth/login')),
    page.getByRole('button', { name: /Iniciar sesión/i }).click()
  ]);
  if (!response.ok()) throw new Error(`Ingreso del usuario de prueba: ${response.status()} ${await response.text()}`);
  await expect(page).not.toHaveURL(/\/acceso/);
}

test('aprueba método y tasación, muestra alertas y reconcilia el reporte',async({page,browser},info)=>{
  const account=fixture.accounts[info.project.name];
  const db=new pg.Client({connectionString:databaseUrl});
  const customer=randomUUID(),asset=randomUUID(),evidence=randomUUID(), reviewerId=randomUUID();
  const reviewer=`tasador-${reviewerId.slice(0,8)}`;
  const loanIds=[randomUUID(),randomUUID()];
  const bytes=Buffer.from('%PDF-1.4\n%%EOF\n');
  let today='',expires='',evidencePath='';
  await db.connect();
  try {
    const {rows:[owner]}=await db.query(`SELECT m.user_id,u.password_hash,b.id AS branch,o.current_policy_version_id AS policy,
      (now() AT TIME ZONE o.timezone)::date::text today,((now() AT TIME ZONE o.timezone)::date+30)::text expires
      FROM memberships m JOIN users u ON u.id=m.user_id JOIN organizations o ON o.id=m.tenant_id
      JOIN branches b ON b.tenant_id=m.tenant_id AND b.is_main WHERE m.tenant_id=$1 AND m.role='OWNER'`,[account.tenantId]);
    today=owner.today; expires=owner.expires;
    await db.query("SELECT set_config('app.tenant_id',$1,false)",[account.tenantId]);
    await db.query(`UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code='ESSENTIAL'),status='ACTIVE',
      trial_ends_at=NULL,current_period_ends_at=now()+interval '1 month' WHERE tenant_id=$1`,[account.tenantId]);
    const policy=owner.policy??randomUUID();
    if(!owner.policy){
      await db.query(`INSERT INTO tenant_policy_versions(id,tenant_id,version,config,config_hash,change_reason)
        VALUES($1,$2,1,'{}',encode(digest('{}','sha256'),'hex'),'Política sintética del navegador')`,[policy,account.tenantId]);
      await db.query('UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1',[account.tenantId,policy]);
    }
    const role=randomUUID();
    await db.query("INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Revisor de tasación',$2,$3,$4)",
      [reviewerId,reviewer,`${reviewer}@example.test`,owner.password_hash]);
    await db.query(`INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'COLLATERAL_REVIEWER','Revisor de garantías',
      ARRAY['guarantees.view','guarantees.validate','loans.view','clients.view','branches.view-all','reports.view','reports.export'])`,
      [role,account.tenantId]);
    await db.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)",[account.tenantId,reviewerId,role]);
    await db.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,status,approval_status,created_by,reviewed_by,reviewed_at,
      policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,'Ana','Sintética','8095550144','ACTIVE','APPROVED',$3,$4,now(),$5,'{}',$6,$6)`,
      [customer,account.tenantId,owner.user_id,reviewerId,policy,owner.branch]);
    await db.query(`INSERT INTO collateral_assets(id,tenant_id,client_id,asset_type,description,estimated_value,owner_name,validation_status,created_by)
      VALUES($1,$2,$3,'Vehículo','Bien sintético compartido',9000,'Ana Sintética','VALIDATED',$4)`,
      [asset,account.tenantId,customer,owner.user_id]);
    for(const [index,loanId] of loanIds.entries()){
      await db.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,
        frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES($1,$2,$3,$4,1000,'DOP',0,1,'MONTHLY',$5::date+30,0,1000,'ACTIVE',$6,$7,'{}',$8,$8)`,
        [loanId,account.tenantId,customer,`PRE-COB-00${index+1}`,today,owner.user_id,policy,owner.branch]);
      await db.query(`INSERT INTO loan_disbursements(tenant_id,loan_id,idempotency_key,request_hash,operational_date,disbursed_by,status)
        VALUES($1,$2,$3,repeat('c',64),$4,$5,'CONFIRMED')`,[account.tenantId,loanId,randomUUID(),today,owner.user_id]);
      await db.query(`INSERT INTO installments(tenant_id,loan_id,installment_number,due_date,principal_amount,interest_amount,total_amount,paid_amount,balance_after,status)
        VALUES($1,$2,1,$3::date+30,1000,0,1000,0,0,'PENDING')`,[account.tenantId,loanId,today]);
      await db.query('INSERT INTO loan_collateral(tenant_id,loan_id,collateral_id,linked_by) VALUES($1,$2,$3,$4)',
        [account.tenantId,loanId,asset,owner.user_id]);
    }
    const file=randomUUID(), key=`${account.tenantId}/${file.slice(0,2)}/${file}.pdf`;
    evidencePath=resolve(work!,'private-files',key);
    mkdirSync(dirname(evidencePath),{recursive:true,mode:0o700});
    writeFileSync(evidencePath,bytes,{mode:0o600});
    await db.query(`INSERT INTO stored_files(id,tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
      VALUES($1,$2,$3,'tasacion.pdf','application/pdf','pdf',$4,$5,'SKIPPED_DEVELOPMENT',$6)`,
      [file,account.tenantId,key,bytes.length,createHash('sha256').update(bytes).digest('hex'),owner.user_id]);
    await db.query(`INSERT INTO guarantee_documents(id,tenant_id,collateral_id,file_id,document_type,title,version,created_by)
      VALUES($1,$2,$3,$4,'APPRAISAL','Tasación sintética',1,$5)`,[evidence,account.tenantId,asset,file,owner.user_id]);
  }finally{ await db.end(); }

  const location=fixture.uiOrigin+'/valoracion-garantias';
  await login(page,account.username,account.password);
  await page.goto(fixture.uiOrigin+`/prestamos/${loanIds[0]}/operaciones`);
  await page.getByRole('link',{name:'Valoración y cobertura'}).click();
  await expect(page.getByRole('heading',{name:'Valoración de garantías'})).toBeVisible();
  await page.getByRole('button',{name:'Nueva metodología'}).click();
  await page.getByLabel('Nombre',{exact:true}).fill('Método de prueba');
  await page.getByLabel('Porcentaje admisible sobre valor comercial').fill('80');
  await page.getByLabel('Porcentaje admisible sobre valor de realización').fill('90');
  await page.getByLabel('Fundamento de la metodología').fill('Política sintética para verificar cobertura.');
  await page.getByRole('button',{name:'Enviar metodología a revisión'}).click();
  await expect(page.getByText('Otra persona autorizada debe revisar esta metodología.')).toBeVisible();

  const reviewerPage=await browser.newPage(info.project.use);
  await login(reviewerPage,reviewer,account.password);
  await reviewerPage.goto(location);
  await reviewerPage.getByRole('button',{name:'Aprobar metodología'}).click();
  await reviewerPage.getByLabel('Motivo de la decisión').fill('Reglas revisadas en la prueba.');
  await reviewerPage.getByRole('button',{name:'Confirmar decisión'}).click();
  await expect(reviewerPage.getByText('Método de prueba · versión 1 · Aprobada')).toBeVisible();

  await page.goto(location+`?bien=${asset}`);
  await page.getByRole('button',{name:'Nueva valoración'}).click();
  for (const [label,value] of [
    ['Valor comercial','2000'],['Valor de realización tasado','1600'],['Propiedad respaldada (%)','75'],
    ['Responsable de tasación','Tasador de prueba'],['Avisar desde',today],['Vence el',expires],
    ['Justificación','Cobertura documentada en tasación sintética.']
  ]) await page.getByLabel(label,{exact:true}).fill(value);
  await page.getByLabel('Evidencia de tasación y cargas').selectOption(evidence);
  await page.getByRole('button',{name:'Agregar gravamen'}).click();
  const lien=page.getByRole('group',{name:'Gravamen 1'});
  await lien.getByLabel('Referencia').fill('Gravamen anterior');
  await lien.getByLabel('Prelación').fill('1');
  await lien.getByLabel('Importe').fill('280');
  for(const [i,percent] of ['60','40'].entries()){
    await page.getByRole('button',{name:'Agregar distribución'}).click();
    const box=page.getByRole('group',{name:`Distribución ${i+1}`});
    await box.getByLabel('Préstamo').selectOption({label:`PRE-COB-00${i+1} · DOP`});
    await box.getByLabel('Porcentaje asignado').fill(percent);
  }
  await page.getByRole('button',{name:'Enviar valoración a revisión'}).click();
  await expect(page.getByText('Otra persona autorizada debe revisar esta valoración.')).toBeVisible();
  await reviewerPage.goto(page.url());
  const attachment=reviewerPage.waitForEvent('download');
  await reviewerPage.getByRole('button',{name:'Descargar Tasación sintética'}).click();
  expect((await attachment).suggestedFilename()).toBe('evidencia.pdf');
  await reviewerPage.getByRole('button',{name:'Aprobar valoración'}).click();
  await reviewerPage.getByLabel('Motivo de la decisión').fill('Validada la distribución sin exceder el disponible.');
  writeFileSync(evidencePath,Buffer.from('%PDF-1.4\nAlterada\n'));
  try {
    await reviewerPage.getByRole('button',{name:'Confirmar decisión'}).click();
    await expect(reviewerPage.getByRole('alert')).toContainText('comprobación de integridad');
  }finally{ writeFileSync(evidencePath,bytes); }
  await reviewerPage.getByRole('button',{name:'Confirmar decisión'}).click();
  await expect(reviewerPage.getByText('Versión 1 · Inicial · Aprobada')).toBeVisible();
  await expect(reviewerPage.getByText(/Valor elegible 800[,.]00 DOP/)).toBeVisible();

  await page.goto(fixture.uiOrigin+'/mis-tareas');
  await expect(page.getByText('Garantías por revalorar',{exact:true})).toBeVisible();
  await page.goto(fixture.uiOrigin+'/notificaciones');
  await expect(page.getByRole('link',{name:'Consultar garantías por revalorar'})).toBeVisible();
  await page.goto(location+'?revalorar=1');
  await expect(page.getByRole('link',{name:/Bien sintético compartido/})).toBeVisible();

  await reviewerPage.getByRole('link',{name:'Reporte de cobertura'}).click();
  await expect(reviewerPage.getByRole('row').filter({hasText:'PRE-COB-001'})).toContainText(/480[,.]00/);
  await expect(reviewerPage.getByRole('row').filter({hasText:'PRE-COB-002'})).toContainText(/320[,.]00/);
  for(const format of ['CSV','XLSX','PDF']){
    const [download]=await Promise.all([reviewerPage.waitForEvent('download'),
      reviewerPage.getByRole('button',{name:new RegExp('Exportar '+format)}).click()]);
    const path=await download.path();
    expect(path).toBeTruthy();
    if(format==='CSV'){
      const data=readFileSync(path!,'utf8');
      expect(data).toMatch(/PRE-COB-001.*480/); expect(data).toMatch(/PRE-COB-002.*320/);
    }else if(format==='XLSX'){
      const data=execFileSync('unzip',['-p',path!,'xl/worksheets/sheet1.xml'],{encoding:'utf8'});
      expect(data).toContain('PRE-COB-001'); expect(data).toContain('480'); expect(data).toContain('320');
    }else{
      const content=readFileSync(path!).toString('latin1');
      expect(content.startsWith('%PDF')).toBe(true);
      expect(content).toContain('PRE-COB-001');
      expect(content).toMatch(/\(480[,.]00\)/);
      expect(content).toMatch(/\(320[,.]00\)/);
    }
  }
  await reviewerPage.goto(fixture.uiOrigin+'/reportes');
  await expect(reviewerPage.getByRole('link',{name:/Cobertura de garantías reales/})).toBeVisible();
  await reviewerPage.close();
  await page.goto(fixture.uiOrigin+`/clientes/${customer}`);
  await page.getByRole('tab',{name:/^Garantías/}).click();
  await page.getByRole('link',{name:'Valoración y cobertura'}).click();
  await expect(page.getByRole('link',{name:/Bien sintético compartido/})).toBeVisible();
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { AlgoBackClient } from '../src/modules/subscriptions/algoback/algoback.client.js';
import { AlgoBackError } from '../src/modules/subscriptions/algoback/algoback.errors.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { algoBackPlansCurrentResponseFixture } from './fixtures/algoback-plans-contract.fixture.js';

const enabled=process.env.RUN_POSTGRES_TESTS==='1';

test('AlgoBack P2: onboarding, lifecycle, mirror y RLS reales',{skip:!enabled},async t=>{
  const {pool,withTenant}=await import('../src/core/database/database.js');
  const {config}=await import('../src/core/config/environment.js');
  const {AlgoBackProvisioningService}=await import(
    '../src/modules/subscriptions/algoback/algoback-provisioning.service.js'
  );
  const catalog=await import('../src/modules/subscriptions/algoback/algoback-catalog.repository.js');
  const originalAuthority=config.SUBSCRIPTION_BILLING_AUTHORITY;
  config.SUBSCRIPTION_BILLING_AUTHORITY='ALGOBACK';
  const tenants=[randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID()];
  const users=tenants.map(()=>randomUUID());
  const query=<T>(tenant:string,work:(client:PoolClient)=>Promise<T>)=>withTenant(tenant,work);
  t.after(async()=>{
    config.SUBSCRIPTION_BILLING_AUTHORITY=originalAuthority;
    const cleanup=await pool.connect();
    try {
      for (const tenant of tenants) await purgeTenant(cleanup,tenant);
      await cleanup.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[users]);
    } finally {cleanup.release();await pool.end();}
  });

  async function createTenant(index:number,input:{entity:'PERSON'|'COMPANY';rnc?:string;cedula?:string;declared?:boolean}) {
    return query(tenants[index]!,async sql=>{
      await sql.query(`INSERT INTO organizations(
        id,name,slug,legal_name,entity_type,tax_id_type,tax_id,contact_email,currency,timezone,identity_declared_at
      ) VALUES($1,$2,$3,$2,$4,$5,$6,$7,'DOP','America/Santo_Domingo',CASE WHEN $8::boolean THEN now() END)`,[
        tenants[index],`Tenant P2 ${index}`,`p2-${tenants[index]}`,input.entity,
        input.rnc?'RNC':input.cedula?'CEDULA':null,input.rnc ?? input.cedula ?? null,`owner-${index}@example.test`,
        input.declared ?? false
      ]);
      await sql.query(`INSERT INTO users(id,name,username,email,password_hash)
        VALUES($1,'Owner',$2,$3,'test')`,[users[index],`p2-${users[index]}`,`user-${index}@example.test`]);
      const role=randomUUID();
      await sql.query(`INSERT INTO roles(id,tenant_id,code,name,permissions,is_system,is_owner)
        VALUES($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,[role,tenants[index]]);
      await sql.query(`INSERT INTO memberships(id,tenant_id,user_id,role,role_id)
        VALUES($1,$2,$3,'OWNER',$4)`,[randomUUID(),tenants[index],users[index],role]);
      const subscription=await sql.query<{id:string}>(`INSERT INTO subscriptions(
        tenant_id,plan_id,status,trial_ends_at,billing_authority
      ) SELECT $1,id,'TRIALING',CURRENT_TIMESTAMP+interval '14 days','ALGOBACK'
          FROM plans WHERE code='TRIAL' RETURNING id`,[tenants[index]]);
      return subscription.rows[0]!.id;
    });
  }
  await createTenant(0,{entity:'COMPANY',rnc:'130862346'});
  await createTenant(1,{entity:'PERSON'});
  await createTenant(2,{entity:'COMPANY',rnc:'130862346'});
  await createTenant(3,{entity:'COMPANY',rnc:'130862354'});
  await createTenant(4,{entity:'COMPANY',rnc:'130862362'});
  // Identidad declarada al registrarse (133): persona física con cédula y empresa con RNC.
  await createTenant(5,{entity:'PERSON',cedula:'00112345673',declared:true});
  await createTenant(6,{entity:'COMPANY',rnc:'130862372',declared:true});

  const lease=randomUUID();
  if (await catalog.acquireCatalogLease(lease,30_000)) await catalog.saveCatalog({
    owner:lease,fingerprint:'d'.repeat(64),plans:[
      {externalPlanCode:'esencial',name:'Esencial',currency:'USD',priceMonthly:12,priceYearly:120,
        priceYearlyPerMonth:10,maxUsers:2,maxClients:500,maxActiveLoans:500,maxBranches:1,
        maxLoanProducts:3,includedFeatures:['Crédito'],enabledModules:[]},
      {externalPlanCode:'profesional',name:'Profesional',currency:'USD',priceMonthly:24,priceYearly:240,
        priceYearlyPerMonth:20,maxUsers:8,maxClients:5000,maxActiveLoans:5000,maxBranches:5,
        maxLoanProducts:15,includedFeatures:['Operación'],enabledModules:['collections','portfolio','cash']},
      {externalPlanCode:'avanzado',name:'Avanzado',currency:'USD',priceMonthly:39,priceYearly:390,
        priceYearlyPerMonth:32.5,maxUsers:20,maxClients:15000,maxActiveLoans:15000,maxBranches:12,
        maxLoanProducts:40,includedFeatures:['Control'],enabledModules:['collections','portfolio','cash','accounting','employees','payroll']},
      {externalPlanCode:'empresarial',name:'Empresarial',currency:'USD',priceMonthly:69,priceYearly:690,
        priceYearlyPerMonth:57.5,maxUsers:null,maxClients:null,maxActiveLoans:null,maxBranches:null,
        maxLoanProducts:null,includedFeatures:['Escala'],enabledModules:['collections','portfolio','cash','accounting','employees','payroll']}
    ]
  });

  let externalPlan:'esencial'|'profesional'|'avanzado'|'empresarial'='esencial';
  let externalCycle:'mensual'|'anual'='mensual';
  let externalState:'activa'|'cancelada_pendiente'|'cancelada'|'suspendida'='activa';
  let recurringCard:string|null=null;
  let charged=false;
  let paymentMethodApta=true;
  let wrongSubscriptionTenant=false;
  let nextChargeOn:string|null='2026-10-01';
  let remotePaymentPending=false;
  const requests:{path:string;body:Record<string,unknown>}[]=[];
  const client=new AlgoBackClient({baseUrl:'https://never-contact.invalid',
    apiKey:'test_algoback_key_only',secret:'test_algoback_hmac_secret_not_real_108',
    timeoutMs:1000,maxRetries:0,backoffMs:1},{log:()=>{},fetch:async(url,init)=>{
      const path=new URL(String(url)).pathname; const body=init?.body
        ? JSON.parse(String(init.body)) as Record<string,unknown>:{};
      requests.push({path,body});
      // Contratar y cambiar de plan confirman el catálogo en AlgoBack antes del comando.
      if (path==='/api/w/planes') return Response.json(algoBackPlansCurrentResponseFixture());
      if (/^\/api\/w\/clientes\/\d+\/metodo-pago$/.test(path)) {
        const tenantId=Number(path.split('/')[4]);
        return Response.json({success:true,data:{tenant_id:tenantId,
          tiene_tarjeta:paymentMethodApta,apta_para_cobro:paymentMethodApta,
          tarjeta:paymentMethodApta?{metodo_pago_id:73010,marca:'visa',ultimos_4:'5112',
            texto:'VISA ****5112',vence:'12/2028',vencida:false,predeterminada:true}:null,
          tarjetas_activas:paymentMethodApta?1:0}});
      }
      if (path==='/api/w/clientes') return Response.json({success:true,data:{
        // Sin rnc (persona física o empresa sin RNC) AlgoBack también crea el cliente.
        tenant_id:body.rnc==='' || String(body.rnc).length===11?71010+Number(String(body.nombre).split(' ').pop())
          :body.rnc==='130862354'?71003:body.rnc==='130862372'?71006:71001,
        nombre:'Tenant P2',rnc:body.rnc}});
      if (path==='/api/w/sesiones-pago') return Response.json({success:true,data:{
        token:'token-efimero-de-prueba-0001',expira_en:'2099-01-01T00:00:00Z'}});
      if (path==='/api/w/suscripciones') {
        nextChargeOn='2099-01-01';
        return Response.json({success:true,data:{
        suscripcion_id:72001,tenant_id:71001,servicio:'AlgoCredito',plan:externalPlan,
        ciclo:externalCycle,monto:12,moneda:'USD',estado:'activa',proximo_cobro:nextChargeOn}});
      }
      if (path.endsWith('/cobrar')) {
        charged=true;
        return Response.json({success:true,data:{pago_id:73002,resultado:'aprobado'}});
      }
      if (path.endsWith('/plan')) {
        externalPlan=body.plan as typeof externalPlan; externalCycle=body.ciclo as typeof externalCycle;
        return Response.json({success:true,data:{suscripcion_id:72001,plan:externalPlan,
          ciclo:externalCycle,aplicar:body.aplicar,prorrateo:null}});
      }
      if (path.endsWith('/estado')) {
        externalState=body.accion==='cancelar'?'cancelada_pendiente':'activa';
        return Response.json({success:true,data:{suscripcion_id:72001,estado:externalState}});
      }
      if (path.endsWith('/pagos')) return Response.json({success:true,data:[...(charged?[{pago_id:73002,fecha:'2026-10-13T12:00:00Z',monto:12,moneda:'USD',estado:'completado'}]:[]),{
        pago_id:73001,fecha:'2026-09-08T12:00:00Z',monto:720,moneda:'DOP',
        monto_origen:12,moneda_origen:'USD',tasa:60,metodo:'tarjeta',estado:'completado',encf:'E310000000001'
      }],paginacion:{page:1,limit:25,total:charged?2:1}});
      return Response.json({success:true,data:{suscripcion_id:72001,tenant_id:wrongSubscriptionTenant?99999:71001,cliente:'Tenant P2 0',
        estado:externalState,plan:externalPlan,ciclo:externalCycle,monto:12,moneda:'USD',
        proximo_cobro:nextChargeOn,tarjeta_recurrente:recurringCard,
        intentos_cobro_fallidos:0,ultimo_error_cobro:null,
        pagos_recientes:remotePaymentPending?[{pago_id:73003,fecha:'2026-09-28T12:00:00Z',monto:12,moneda:'USD',estado:'pendiente'}]:charged?[{pago_id:73002,fecha:'2026-09-28T12:00:00Z',monto:850,
          moneda:'DOP',estado:'completado'}]:[]}});
    }});
  const service=new AlgoBackProvisioningService(client);

  await t.test('RNC válido: #1 una vez y restart no duplica tenant',async()=>{
    const linked=await service.provisionTenant(tenants[0]!);
    assert.equal(linked?.externalTenantId,'71001');
    await new AlgoBackProvisioningService(client).provisionTenant(tenants[0]!);
    assert.equal(requests.filter(item=>item.path==='/api/w/clientes').length,1);
  });
  await t.test('PERSON sin identificación se provisiona igual que COMPANY',async()=>{
    const linked=await service.provisionTenant(tenants[1]!);
    assert.equal(linked?.externalTenantId,'71011');
    const state=await query(tenants[1]!,sql=>sql.query(
      'SELECT provisioning_status,algoback_tenant_id FROM algoback_tenant_links WHERE tenant_id=$1',[tenants[1]]));
    assert.equal(state.rows[0].provisioning_status,'TENANT_CREATED');
    assert.equal(state.rows[0].algoback_tenant_id,'71011');
    const sent=requests.filter(item=>item.path==='/api/w/clientes' && item.body.nombre==='Tenant P2 1');
    assert.equal(sent.length,1);
    assert.deepEqual(Object.keys(sent[0]!.body).sort(),['email_notificaciones','nombre','rnc']);
    assert.equal(sent[0]!.body.rnc,'');
  });
  await t.test('PERSON declarada con cédula: se provisiona con la cédula como texto',async()=>{
    const linked=await service.provisionTenant(tenants[5]!);
    assert.equal(linked?.externalTenantId,'71015');
    assert.notEqual(linked?.provisioningStatus,'WAITING_FISCAL_ID');
    const sent=requests.filter(item=>item.path==='/api/w/clientes' && item.body.nombre==='Tenant P2 5');
    assert.equal(sent.length,1);
    assert.deepEqual(Object.keys(sent[0]!.body).sort(),['email_notificaciones','nombre','rnc']);
    assert.equal(sent[0]!.body.rnc,'00112345673');
    const billing=await service.billing(tenants[5]!);
    assert.equal('requiresFiscalId' in billing,false);
    assert.equal('personContractPending' in billing,false);
    // Repetir no crea otro cliente remoto.
    await service.provisionTenant(tenants[5]!);
    assert.equal(requests.filter(item=>item.path==='/api/w/clientes' && item.body.nombre==='Tenant P2 5').length,1);
  });
  await t.test('trial sin suscripción remota: elegir_tarjeta prevalida y agregar_tarjeta habilita el alta',async()=>{
    const originalModal=config.ALGOBACK_BILLING_MODAL_BASE_URL;
    config.ALGOBACK_BILLING_MODAL_BASE_URL='https://pagos.example.test';
    try {
      const before=requests.length;
      for (const purpose of ['elegir_tarjeta','agregar_tarjeta','eliminar_tarjeta'] as const) {
        const session=await service.createPaymentSession({tenantId:tenants[5]!,purpose});
        assert.equal(session.token,'token-efimero-de-prueba-0001');
        assert.equal(session.modalBaseUrl,'https://pagos.example.test');
      }
      const sent=requests.slice(before).filter(item=>item.path==='/api/w/sesiones-pago');
      assert.equal(sent.length,3);
      assert.deepEqual(sent.map(item=>item.body),[
        {tenant_id:71015,proposito:'elegir_tarjeta'},
        {tenant_id:71015,proposito:'agregar_tarjeta'},
        {tenant_id:71015,proposito:'eliminar_tarjeta'}
      ],'solo tenant_id y propósito; nunca PAN/CVC');
      const link=await query(tenants[5]!,sql=>sql.query(
        'SELECT count(*)::int AS n FROM algoback_subscription_links WHERE tenant_id=$1',[tenants[5]]));
      assert.equal(link.rows[0].n,0,'la sesión no crea suscripción remota');
      // Fuera de la prueba no hay atajo: sin suscripción remota, 409.
      await query(tenants[5]!,sql=>sql.query(`UPDATE subscriptions SET status='CANCELLED' WHERE tenant_id=$1`,[tenants[5]]));
      await assert.rejects(service.createPaymentSession({tenantId:tenants[5]!,purpose:'agregar_tarjeta'}),
        (error:any)=>error.code==='ALGOBACK_SUBSCRIPTION_NOT_LINKED' && error.status===409);
      await query(tenants[5]!,sql=>sql.query(`UPDATE subscriptions SET status='TRIALING' WHERE tenant_id=$1`,[tenants[5]]));
    } finally { config.ALGOBACK_BILLING_MODAL_BASE_URL=originalModal; }
  });
  await t.test('COMPANY declarada: provisiona y después la identidad queda bloqueada en PostgreSQL',async()=>{
    const linked=await service.provisionTenant(tenants[6]!);
    assert.ok(linked?.externalTenantId);
    const sent=requests.filter(item=>item.path==='/api/w/clientes' && item.body.rnc==='130862372');
    assert.equal(sent.length,1);
    assert.deepEqual(Object.keys(sent[0]!.body).sort(),['email_notificaciones','nombre','rnc'],'solo el contrato documentado');
    // Cambiar cédula/RNC, tipo o número ya no es una edición de perfil.
    for (const change of [
      `UPDATE organizations SET tax_id='130862346' WHERE id=$1`,
      `UPDATE organizations SET entity_type='PERSON', tax_id_type='CEDULA', tax_id='00112345673' WHERE id=$1`,
      `UPDATE organizations SET identity_declared_at=NULL WHERE id=$1`
    ]) {
      await assert.rejects(query(tenants[6]!,sql=>sql.query(change,[tenants[6]])),
        (error:any)=>String(error.message).includes('TENANT_IDENTITY_LOCKED_133'));
    }
    // Lo demás del perfil sigue editable.
    await query(tenants[6]!,sql=>sql.query(`UPDATE organizations SET contact_phone='(809) 555-0100' WHERE id=$1`,[tenants[6]]));
  });
  await t.test('dos jobs concurrentes producen un solo tenant remoto',async()=>{
    const before=requests.filter(item=>item.path==='/api/w/clientes' && item.body.rnc==='130862354').length;
    const concurrent=await Promise.allSettled([
      service.provisionTenant(tenants[3]!),service.provisionTenant(tenants[3]!)
    ]);
    assert.equal(concurrent.filter(result=>result.status==='fulfilled').length,1);
    assert.equal(concurrent.filter(result=>result.status==='rejected').length,1);
    const linked=await service.provisionTenant(tenants[3]!);
    assert.equal(linked?.externalTenantId,'71003');
    assert.equal(requests.filter(item=>item.path==='/api/w/clientes' && item.body.rnc==='130862354').length-before,1);
  });
  await t.test('#21 bloquea la contratación sin método apto y no crea una operación #2',async()=>{
    paymentMethodApta=false;
    const plan=await pool.query<{id:string}>("SELECT id FROM plans WHERE code='ESSENTIAL'");
    const before=requests.length;
    await assert.rejects(service.createSubscription({tenantId:tenants[5]!,
      localPlanId:plan.rows[0]!.id,cycle:'MONTHLY'}),
      (error:any)=>error.code==='ALGOBACK_PAYMENT_METHOD_REQUIRED' && error.status===409);
    const attempted=requests.slice(before).map(item=>item.path);
    assert.ok(attempted.some(path=>path==='/api/w/clientes/71015/metodo-pago'));
    assert.ok(!attempted.includes('/api/w/suscripciones'));
    const link=await query(tenants[5]!,sql=>sql.query(
      'SELECT provisioning_status,algoback_subscription_id FROM algoback_subscription_links WHERE tenant_id=$1',[tenants[5]]));
    assert.equal(link.rows[0]?.algoback_subscription_id,null);
    assert.notEqual(link.rows[0]?.provisioning_status,'SUBSCRIPTION_CREATING');
    paymentMethodApta=true;
  });
  await t.test('#2 omits date/amount and #7/#8 confirm initial paid access',async()=>{
    const plan=await pool.query<{id:string}>("SELECT id FROM plans WHERE code='ESSENTIAL'");
    const before=requests.length;
    const result=await service.createSubscription({tenantId:tenants[0]!,localPlanId:plan.rows[0]!.id,cycle:'MONTHLY'});
    assert.equal(result.provisioningStatus,'PAYMENT_SETUP_PENDING');
    const attempt=requests.slice(before);
    const paths=attempt.map(item=>item.path);
    assert.ok(paths.indexOf('/api/w/planes')>=0
      && paths.indexOf('/api/w/planes')<paths.indexOf('/api/w/clientes/71001/metodo-pago')
      && paths.indexOf('/api/w/clientes/71001/metodo-pago')<paths.indexOf('/api/w/suscripciones'),
    'catálogo y aptitud de cobro se confirman antes de #2');
    const request=attempt.find(item=>item.path==='/api/w/suscripciones')!;
    assert.deepEqual(Object.keys(request.body).sort(),
      ['ciclo','plan','referencia_externa','tenant_id']);
    const entitlement=await query(tenants[0]!,sql=>catalog.currentEntitlement(sql,tenants[0]!));
    assert.equal(entitlement?.externalPlanCode,'esencial');
    assert.ok(!paths.includes('/api/w/sesiones-pago'),
      'la garantía server-side usa solo #21 y no crea una sesión del navegador');
  });
  await t.test('GET #4 rejects an explicit wrong tenant without altering the confirmed projection',async()=>{
    const before=await query(tenants[0]!,sql=>sql.query('SELECT external_status,requested_plan,next_billing_on FROM algoback_subscription_links WHERE tenant_id=$1',[tenants[0]]));
    wrongSubscriptionTenant=true;
    try {
      await assert.rejects(service.syncSubscription(tenants[0]!),
        (error:{code?:string})=>error.code==='ALGOBACK_TENANT_IDENTITY_MISMATCH');
    } finally {wrongSubscriptionTenant=false;}
    const after=await query(tenants[0]!,sql=>sql.query('SELECT external_status,requested_plan,next_billing_on FROM algoback_subscription_links WHERE tenant_id=$1',[tenants[0]]));
    assert.deepEqual(after.rows,before.rows);
  });
  await t.test('plan/ciclo no cambia una suscripción activa si #21 rechaza la tarjeta',async()=>{
    const plan=await pool.query<{id:string}>("SELECT id FROM plans WHERE code='PROFESSIONAL'");
    paymentMethodApta=false;
    const before=requests.filter(item=>item.path.endsWith('/plan')).length;
    try {
      await assert.rejects(service.changePlan({tenantId:tenants[0]!,localPlanId:plan.rows[0]!.id,
        cycle:'YEARLY',apply:'inmediato'}),
        (error:{code?:string})=>error.code==='ALGOBACK_PAYMENT_METHOD_REQUIRED');
      assert.equal(requests.filter(item=>item.path.endsWith('/plan')).length,before);
    } finally {paymentMethodApta=true;}
  });
  await t.test('plan/ciclo confirma por #4 antes de reemplazar entitlement',async()=>{
    const plan=await pool.query<{id:string}>("SELECT id FROM plans WHERE code='PROFESSIONAL'");
    const result=await service.changePlan({tenantId:tenants[0]!,localPlanId:plan.rows[0]!.id,
      cycle:'YEARLY',apply:'inmediato'});
    assert.equal(result.entitlement.externalPlanCode,'profesional');
    assert.equal(result.entitlement.billingCycle,'anual');
  });
  await t.test('COMPANY con suscripción activa crea la sesión de pago como antes',async()=>{
    const originalModal=config.ALGOBACK_BILLING_MODAL_BASE_URL;
    config.ALGOBACK_BILLING_MODAL_BASE_URL='https://pagos.example.test';
    try {
      for (const purpose of ['agregar_tarjeta','elegir_tarjeta'] as const) {
        const session=await service.createPaymentSession({tenantId:tenants[0]!,purpose});
        assert.equal(session.token,'token-efimero-de-prueba-0001');
      }
    } finally { config.ALGOBACK_BILLING_MODAL_BASE_URL=originalModal; }
  });
  await t.test('a pending remote payment never permits a second immediate signup charge',async()=>{
    const before=requests.filter(item=>item.path.endsWith('/cobrar')).length;
    const originalCard=recurringCard;recurringCard='VISA ****5112';
    await service.syncSubscription(tenants[0]!);remotePaymentPending=true;
    try {
      await assert.rejects(service.chargeFirstSubscription({tenantId:tenants[0]!,operationId:randomUUID()}),
        (error:{code?:string})=>error.code==='ALGOBACK_AUTOMATIC_CHARGE_DUE');
    } finally {remotePaymentPending=false;charged=false;recurringCard=originalCard;await service.syncSubscription(tenants[0]!);}
    assert.equal(requests.filter(item=>item.path.endsWith('/cobrar')).length,before);
  });
  await t.test('an overdue or unknown automatic date prevents another manual charge',async()=>{
    const originalDate=nextChargeOn, originalCard=recurringCard;recurringCard='VISA ****5112';
    for(const date of ['2000-01-01',null] as const) {
      nextChargeOn=date;
      try {
        await service.syncSubscription(tenants[0]!);
        const before=requests.filter(item=>item.path.endsWith('/cobrar')).length;
        const projection=await service.billing(tenants[0]!);
        assert.equal(projection.canChargeNow,false);
        assert.equal(projection.billingDateStatus,date?'OVERDUE':'UNKNOWN');
        await assert.rejects(service.chargeFirstSubscription({tenantId:tenants[0]!,operationId:randomUUID()}),
          (error:{code?:string})=>error.code==='ALGOBACK_AUTOMATIC_CHARGE_DUE');
        assert.equal(requests.filter(item=>item.path.endsWith('/cobrar')).length,before);
      } finally {nextChargeOn=originalDate;await service.syncSubscription(tenants[0]!);}
    }
    recurringCard=originalCard;await service.syncSubscription(tenants[0]!);
  });
  await t.test('selection preview is read-only and web confirmation blocks unquoted linked-plan changes',async()=>{
    const plan=(await pool.query<{id:string}>("SELECT id FROM plans WHERE code='ESSENTIAL'")).rows[0]!.id;
    const before=requests.filter(item=>item.path.endsWith('/plan')||item.path==='/api/w/suscripciones').length;
    const preview=await service.previewPlanSelection({tenantId:tenants[0]!,localPlanId:plan,cycle:'YEARLY'});
    assert.equal(preview.mode,'CHANGE');assert.equal(preview.canSubmit,false);
    assert.equal(preview.baseAmount,120);assert.equal(preview.taxAmount,null);assert.equal(preview.totalAmount,null);
    await assert.rejects(service.confirmPlanSelection({tenantId:tenants[0]!,localPlanId:plan,cycle:'YEARLY',
      expectedSelection:{baseAmount:120,firstChargeOn:'2099-01-01',methodId:73010}}),
      (error:{code?:string})=>error.code==='ALGOBACK_PLAN_CHANGE_REVIEW_REQUIRED');
    assert.equal(requests.filter(item=>item.path.endsWith('/plan')||item.path==='/api/w/suscripciones').length,before);
  });
  await t.test('primer cobro usa una operación durable y repetirla no vuelve a cobrar',async()=>{
    recurringCard='Visa ****1111';
    const operationId=(await query(tenants[0]!,sql=>sql.query("SELECT id FROM algoback_operations WHERE tenant_id=$1 AND command='CHARGE_SUBSCRIPTION'",[tenants[0]]))).rows[0].id as string;
    const first=await service.chargeFirstSubscription({tenantId:tenants[0]!,operationId});
    assert.equal(first.outcome,'APPROVED');
    const second=await service.chargeFirstSubscription({tenantId:tenants[0]!,operationId});
    assert.deepEqual(second,first);
    assert.equal(requests.filter(item=>item.path.endsWith('/cobrar')).length,1);
    await assert.rejects(service.chargeFirstSubscription({tenantId:tenants[0]!,operationId:randomUUID()}),
      (error:any)=>error.code==='ALGOBACK_AUTOMATIC_CHARGE_DUE');
    recurringCard=null;
    await service.syncSubscription(tenants[0]!);
  });
  await t.test('cancelada_pendiente conserva estado confirmado y no se convierte en final',async()=>{
    const result=await service.changeState({tenantId:tenants[0]!,action:'cancelar',reason:'Fin de servicio'});
    assert.equal(result.state,'cancelada_pendiente');
    assert.equal(result.entitlement.externalStatus,'cancelada_pendiente');
    const confirmed=await query(tenants[0]!,sql=>sql.query(
      'SELECT last_stage FROM algoback_subscription_links WHERE tenant_id=$1',[tenants[0]]));
    assert.equal(confirmed.rows[0].last_stage,'SUBSCRIPTION_SYNCED');
    // Suscripción remota cancelada: la sesión de pago sigue bloqueada.
    for (const purpose of ['agregar_tarjeta','elegir_tarjeta'] as const) {
      await assert.rejects(service.createPaymentSession({tenantId:tenants[0]!,purpose}),
        (error:any)=>error.code==='ALGOBACK_PAYMENT_SETUP_NOT_ALLOWED' && error.status===409);
    }
    const beforeDeletion=requests.filter(item=>item.path==='/api/w/sesiones-pago').length;
    await assert.rejects(service.createPaymentSession({tenantId:tenants[0]!,purpose:'eliminar_tarjeta'}),
      (error:{code?:string})=>error.code==='ALGOBACK_CARD_DELETE_REVIEW_REQUIRED');
    assert.equal(requests.filter(item=>item.path==='/api/w/sesiones-pago').length,beforeDeletion,'No unsafe deletion token issued');
  });
  await t.test('GET antiguo no confirma cancelación; GET coincidente permite reactivar',async()=>{
    await query(tenants[0]!,sql=>sql.query(
      "UPDATE algoback_subscription_links SET last_stage='STATE_CANCELAR_PENDING' WHERE tenant_id=$1",[tenants[0]]));
    externalState='activa';
    await service.syncSubscription(tenants[0]!);
    const pending=await query(tenants[0]!,sql=>sql.query(
      'SELECT last_stage FROM algoback_subscription_links WHERE tenant_id=$1',[tenants[0]]));
    assert.equal(pending.rows[0].last_stage,'STATE_CANCELAR_PENDING');
    await assert.rejects(service.changeState({tenantId:tenants[0]!,action:'activar',reason:'No confirmado'}),
      (error:any)=>error.code==='ALGOBACK_COMMAND_IN_PROGRESS');
    externalState='cancelada_pendiente';
    const resumed=await service.changeState({tenantId:tenants[0]!,action:'activar',reason:'Continuar servicio'});
    assert.equal(resumed.confirmationPending,false);
    assert.equal(resumed.entitlement.externalStatus,'activa');
    const confirmed=await query(tenants[0]!,sql=>sql.query(
      'SELECT last_stage FROM algoback_subscription_links WHERE tenant_id=$1',[tenants[0]]));
    assert.equal(confirmed.rows[0].last_stage,'SUBSCRIPTION_SYNCED');
  });
  await t.test('proyección confirma suspensión y cancelación final solo en el estado esperado',async()=>{
    for (const [stage,state,expected] of [
      ['STATE_SUSPENDER_PENDING','activa','STATE_SUSPENDER_PENDING'],
      ['STATE_SUSPENDER_PENDING','suspendida','SUBSCRIPTION_SYNCED'],
      ['STATE_ACTIVAR_PENDING','suspendida','STATE_ACTIVAR_PENDING'],
      ['STATE_CANCELAR_PENDING','cancelada','SUBSCRIPTION_SYNCED']
    ] as const) {
      await query(tenants[0]!,sql=>sql.query(
        'UPDATE algoback_subscription_links SET last_stage=$2 WHERE tenant_id=$1',[tenants[0],stage]));
      externalState=state;
      await service.syncSubscription(tenants[0]!);
      const link=await query(tenants[0]!,sql=>sql.query(
        'SELECT last_stage FROM algoback_subscription_links WHERE tenant_id=$1',[tenants[0]]));
      assert.equal(link.rows[0].last_stage,expected);
    }
    externalState='activa';
    await service.syncSubscription(tenants[0]!);
  });
  await t.test('#8 se proyecta separado de payments y queda aislado por RLS',async()=>{
    const result=await service.payments(tenants[0]!,{page:1}); assert.equal(result.total,1,'total de la página remota actual, no del espejo parcial');
    assert.deepEqual(result.items.map(item=>item.paymentId),[73001]);
    const historical=await query(tenants[0]!,sql=>sql.query('SELECT external_payment_id::int AS id FROM saas_billing_payment_mirrors WHERE tenant_id=$1 ORDER BY external_payment_id',[tenants[0]]));
    assert.deepEqual(historical.rows.map(row=>row.id),[73001,73002],'el pago anterior sigue íntegro aunque no pertenezca a esta página remota');
    const invisible=await query(tenants[1]!,sql=>sql.query(
      'SELECT id FROM saas_billing_payment_mirrors WHERE tenant_id=$1',[tenants[0]]));
    assert.equal(invisible.rowCount,0);
    assert.equal((await pool.query('SELECT id FROM saas_billing_payment_mirrors')).rowCount,0);
    assert.equal((await query(tenants[0]!,sql=>sql.query('SELECT id FROM payments WHERE tenant_id=$1',[tenants[0]]))).rowCount,0);
  });
  await t.test('#1 incierto queda RECONCILIATION_REQUIRED y no reintenta',async()=>{
    const uncertain={request:async()=>{throw new AlgoBackError('TRANSPORT','ALGOBACK_TIMEOUT',null,false,true);}} as never;
    const instance=new AlgoBackProvisioningService(uncertain);
    await assert.rejects(instance.provisionTenant(tenants[2]!));
    const state=await query(tenants[2]!,sql=>sql.query(
      'SELECT provisioning_status FROM algoback_tenant_links WHERE tenant_id=$1',[tenants[2]]));
    assert.equal(state.rows[0].provisioning_status,'RECONCILIATION_REQUIRED');
    const before=requests.length;
    const blocked=await service.provisionTenant(tenants[2]!);
    assert.equal(blocked?.provisioningStatus,'RECONCILIATION_REQUIRED');
    assert.equal(requests.length,before);
    // Sin algoback_tenant_id no hay sesión de pago, ni siquiera en la prueba.
    await assert.rejects(service.createPaymentSession({tenantId:tenants[2]!,purpose:'agregar_tarjeta'}),
      (error:any)=>error.code==='ALGOBACK_TENANT_NOT_LINKED' && error.status===409);
    assert.equal(requests.length,before,'ni alta ni sesión remota con el alta sin reconciliar');
  });
  await t.test('#1 409 queda RECONCILIATION_REQUIRED sin asumir identidad',async()=>{
    let calls=0;
    const conflict=new AlgoBackClient({baseUrl:'https://never-contact.invalid',
      apiKey:'test_algoback_key_only',secret:'test_algoback_hmac_secret_not_real_108',
      timeoutMs:1000,maxRetries:0,backoffMs:1},{log:()=>{},fetch:async()=>{
        calls+=1; return Response.json({success:false,code:'CUSTOMER_EXISTS'},{status:409});
      }});
    await assert.rejects(new AlgoBackProvisioningService(conflict).provisionTenant(tenants[4]!));
    const state=await query(tenants[4]!,sql=>sql.query(
      'SELECT provisioning_status,algoback_tenant_id FROM algoback_tenant_links WHERE tenant_id=$1',[tenants[4]]));
    assert.equal(state.rows[0].provisioning_status,'RECONCILIATION_REQUIRED');
    assert.equal(state.rows[0].algoback_tenant_id,null);
    await service.provisionTenant(tenants[4]!);
    assert.equal(calls,1);
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { guarantorSchema, collateralSchema, guarantorContactSchema } from '../src/modules/guarantees/guarantees.schemas.js';
import { loanGuarantorCreatePayload, loanGuarantorLinkPayload } from '../../frontend/src/app/features/loans/domain/loan-operations-page.logic.js';

test('formulario existente separa persona y vínculo, satisfaciendo el DTO estricto',()=>{
  const form={firstName:'Garante',lastName:'Sintético',documentNumber:'40200000111',phone:'8095550101',monthlyIncome:0,relationshipToClient:'Familiar'};
  const person=loanGuarantorCreatePayload(form);
  assert.equal('relationshipToClient' in person,false);
  assert.equal(guarantorSchema.safeParse(person).success,true);
  assert.equal(loanGuarantorLinkPayload(form).relationshipToClient,'Familiar');
  assert.equal(form.relationshipToClient,'Familiar');
});

test('pasaporte y contacto usan el contrato vigente, sin edición de identidad por contacto', () => {
  const form = { firstName: 'Garante', lastName: 'Sintético', documentType: 'PASSPORT' as const,
    documentNumber: 'PASS-DEMO', issuingCountry: 'do', phone: '8095550101',
    email: 'sintetico@example.test', relationshipToClient: 'Familiar', monthlyIncome: 0 };
  assert.equal(guarantorSchema.parse(loanGuarantorCreatePayload(form)).issuingCountry, 'DO');
  assert.equal(guarantorSchema.safeParse(loanGuarantorCreatePayload({ ...form, issuingCountry: '' })).success, false);
  assert.equal(guarantorContactSchema.safeParse({ phone: form.phone, email: form.email }).success, true);
  assert.equal(guarantorContactSchema.safeParse({ phone: form.phone, documentNumber: 'OTRO' }).success, false);
});

test('valor declarado preserva centavos, acepta cero y rechaza precisión que PostgreSQL redondearía',()=>{
  const data={assetType:'VEHICLE',description:'Bien sintético',ownerName:'Persona sintética'};
  for(const estimatedValue of [0,0.01,100.29,999999999]) assert.equal(collateralSchema.safeParse({...data,estimatedValue}).success,true);
  for(const estimatedValue of [-1,100.001,999999999.999,Infinity,NaN]) assert.equal(collateralSchema.safeParse({...data,estimatedValue}).success,false);
});

test('HTTP real: las rutas de garantías exigen el permiso existente en backend',async()=>{
  const {default:express}=await import('express');
  const {once}=await import('node:events');
  const {randomUUID}=await import('node:crypto');
  const {guaranteesRouter}=await import('../src/modules/guarantees/guarantees.routes.js');
  const app=express();app.use(express.json());
  app.use((req,_res,next)=>{Object.assign(req,{auth:{tenantId:randomUUID(),userId:randomUUID(),roleCode:'CUSTOM',permissions:[]}});next();});
  app.use('/api',guaranteesRouter);
  const server=app.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');const address=server.address();assert.ok(address && typeof address!=='string');
    const id=randomUUID();
    const routes=[['GET',`/loans/${id}/guarantees`],['GET',`/loans/${id}/guarantees/options`],
      ['GET',`/loans/${id}/guarantees/obligations`],['PATCH',`/guarantors/${id}/contact`],['POST',`/clients/${id}/guarantors`],
      ['POST',`/loans/${id}/guarantors/${id}`],['POST',`/clients/${id}/collateral`],['POST',`/loans/${id}/collateral/${id}`],
      ['POST',`/guarantors/${id}/validate`],['POST',`/collateral/${id}/validate`],['POST','/guarantee-documents'],
      ['GET',`/guarantee-documents/${id}/content`],['POST',`/guarantee-documents/${id}/archive`],
      ['POST',`/loan-guarantors/${id}/archive`],['POST',`/loan-collateral/${id}/archive`]];
    for(const [method,route] of routes) {
      const response=await fetch(`http://127.0.0.1:${address.port}/api${route}`,{method,headers:{'Content-Type':'application/json'},...(method==='POST'?{body:'{}'}:{})});
      assert.equal(response.status,403,route);
      assert.equal((await response.json() as {code:string}).code,'PERMISSION_DENIED');
    }
  } finally {await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

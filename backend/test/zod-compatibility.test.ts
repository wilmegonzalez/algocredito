import assert from 'node:assert/strict';
import test from 'node:test';
import {productSchema, productUpdateSchema} from '../src/modules/products/products.schemas.js';
import {loanUpdateSchema} from '../src/modules/loans/loans.schemas.js';
import {cashRegisterUpdateSchema} from '../src/modules/cash/cash.schemas.js';
import {updateBranchSchema} from '../src/modules/branches/branches.schemas.js';
import {agendaTaskUpdateSchema} from '../src/modules/operations/operations.schemas.js';

// Contrato anterior a Zod4: editar texto no sustituye términos omitidos.
const current = {
 name:'Producto vigente',description:'Descripción vigente',minimumAmount:100,maximumAmount:100000,
 annualInterestRate:24,minimumInterestRate:12,maximumInterestRate:36,calculationMethod:'FRENCH_AMORTIZATION',
 minimumInstallments:1,maximumInstallments:52,allowedFrequencies:['MONTHLY'],gracePeriodDays:5,
 lateFeePercent:36,lateFeeMode:'DAILY',fixedPenalty:10,
 charges:[{name:'Servicio',kind:'FIXED',value:25,category:'SERVICE_FEE',collection:'FIRST_INSTALLMENT'}],
 requiredGuarantees:[{code:'GARANTIA',label:'Garantía',minimum:2,required:true}],
 requiredDocuments:[{code:'CEDULA',label:'Identificación',minimum:1,required:true}],
 approvalRules:{minimumApprovals:2,requireOwnerAbove:50000},isActive:false
};
for (const input of [{name:'Nombre nuevo',reason:'Renombrar'},{description:'Descripción nueva',reason:'Aclarar'}]) {
 test(`Zod: PATCH producto conserva todos los atributos omitidos al editar ${'name' in input?'nombre':'descripción'}`,()=>{
  const parsed=productUpdateSchema.parse(input);
  assert.deepEqual(parsed,input);
  const before=productSchema.parse(current);
  const patch=Object.fromEntries(Object.entries(parsed).filter(([key,value])=>key!=='reason'&&value!==undefined));
  const after=productSchema.parse({...before,...patch});
  for (const key of Object.keys(before) as (keyof typeof before)[]) {
   assert.deepEqual(after[key],key in patch?patch[key]:before[key],key);
  }
 });
}
test('Zod: PATCH distingue omitido, undefined, null, vacío y valores explícitos',()=>{
 const reason='Corrección documentada';
 assert.deepEqual(productUpdateSchema.parse({reason}),{reason});
 assert.deepEqual(productUpdateSchema.parse({reason,charges:undefined,lateFeeMode:undefined}),{reason,charges:undefined,lateFeeMode:undefined});
 assert.deepEqual(productUpdateSchema.parse({reason,description:null,minimumInterestRate:null,maximumInterestRate:null}),{reason,description:null,minimumInterestRate:null,maximumInterestRate:null});
 assert.deepEqual(productUpdateSchema.parse({reason,description:'  '}),{reason,description:''});
 assert.equal(productUpdateSchema.safeParse({reason,name:''}).success,false);
 assert.equal(productUpdateSchema.safeParse({reason,charges:null}).success,false);
 assert.deepEqual(productUpdateSchema.parse({reason,charges:[],isActive:false,lateFeeMode:'FLAT'}),{reason,charges:[],isActive:false,lateFeeMode:'FLAT'});
});
test('Zod: PATCH de préstamos, Caja, sucursales y agenda tampoco materializa defaults ni transformaciones omitidas',()=>{
 assert.deepEqual(loanUpdateSchema.parse({purpose:'Nuevo propósito',reason:'Corrección'}),{purpose:'Nuevo propósito',reason:'Corrección'});
 assert.deepEqual(cashRegisterUpdateSchema.parse({name:'Caja principal',reason:'Corrección'}),{name:'Caja principal',reason:'Corrección'});
 assert.deepEqual(updateBranchSchema.parse({name:'Sucursal principal'}),{name:'Sucursal principal'});
 assert.deepEqual(agendaTaskUpdateSchema.parse({title:'Nuevo título'}),{title:'Nuevo título'});
 assert.equal(agendaTaskUpdateSchema.safeParse({}).success,false);
});

test('Zod: clientes PATCH omiten identificación; default de nómina conserva la coerción anterior',async()=>{
 const {clientPatchSchema}=await import('../src/shared/http/request-helpers.js');
 const {payrollCalculationSchema}=await import('../src/modules/payroll/payroll.schemas.js');
 assert.deepEqual(clientPatchSchema.parse({firstName:'María'}),{firstName:'María'});
 const parsed=payrollCalculationSchema.shape.adjustments.parse([{employeeId:'11111111-1111-0111-1111-111111111111'}]);
 assert.equal(parsed[0].workedDays,0);
});
test('Zod: rechazo de colecciones sobredimensionadas limita los errores sin aceptar la carga',async()=>{
 const {z}=await import('zod');
 const schema=z.array(z.object({amount:z.number().positive()}).strict()).max(20);
 const result=schema.safeParse(Array.from({length:10000},()=>({amount:'invalid'})));
 assert.equal(result.success,false);
 if(!result.success)assert.ok(result.error.issues.length<=2,'La validación debe detenerse antes de acumular errores por cada elemento.');
 assert.deepEqual(schema.parse([{amount:25}]),[{amount:25}]);
});

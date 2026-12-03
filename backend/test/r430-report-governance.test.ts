import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { approvedMapping, governanceProposal } from '../src/modules/reports/report-governance.js';
import { readBranchGoals } from '../src/modules/reports/report-branch-goals.js';
import { buildIncomeStatement, type AccountNode, type ReportLine } from '../src/modules/financial-reporting/financial-reporting.logic.js';
import { REPORT_BY_CODE } from '../src/modules/reports/report-catalog.js';
import { renderDetailedReport } from '../src/modules/reports/report-export.service.js';
import { strFromU8, unzipSync } from 'fflate';

const tenantId='11111111-1111-4111-8111-111111111111';
const userId='22222222-2222-4222-8222-222222222222';
const branchId='33333333-3333-4333-8333-333333333333';
const lineId='44444444-4444-4444-8444-444444444444';
const from='2026-10-01',to='2026-10-31';

test('metas validan el contrato completo y el mapeo rechaza cuentas duplicadas',()=>{
  const goal={kind:'GOAL',branchId,effectiveOn:from,reason:'Presupuesto de sucursal sintético',payload:{
    metric:'DELINQUENCY',formula:'PAR60',from,to,currency:'DOP',responsible:userId,direction:'DOWN',target:'4.95',weight:'20'
  }};
  assert.ok(governanceProposal.safeParse(goal).success);
  assert.ok(!governanceProposal.safeParse({...goal,payload:{...goal.payload,formula:'NET_MARGIN'}}).success);
  assert.ok(!governanceProposal.safeParse({...goal,payload:{...goal.payload,currency:''}}).success);
  assert.ok(!governanceProposal.safeParse({...goal,effectiveOn:'2026-11-01'}).success);
  const entries=[{accountId:userId,lineId}];
  const map={kind:'MAP',effectiveOn:'2026-11-01',reason:'Propuesta sintética de clasificación',payload:{entries,baseVersion:null}};
  assert.ok(governanceProposal.safeParse(map).success);
  assert.ok(!governanceProposal.safeParse({...map,payload:{entries:[...entries,...entries],baseVersion:null}}).success);
});

test('el comparativo conserva su clasificación y ambas columnas cuadran con el mayor',()=>{
  const account:AccountNode={id:userId,parentId:null,code:'410',name:'Ingreso',accountType:'INCOME',normalBalance:'CREDIT'};
  const line=(id:string):ReportLine=>({id,statement:'INCOME_STATEMENT',lineKey:id,label:id,section:'INCOME',sortOrder:10});
  const result=buildIncomeStatement({accounts:[account],lines:[line('anterior'),line('vigente')],
    accountLines:new Map([[userId,'anterior']]),
    mappingsByColumn:{current:new Map([[userId,'vigente']]),comparative:new Map([[userId,'anterior']])},
    columns:[{key:'current',label:'Octubre',from,to},{key:'comparative',label:'Septiembre',from:'2026-09-01',to:'2026-09-30'}],
    balances:{current:{byAccount:new Map([[userId,-9595n]])},comparative:{byAccount:new Map([[userId,-5555n]])}},scale:'CENTS'});
  assert.deepEqual(result.rows.find(row=>row.lineId==='anterior')?.amounts,{current:'0.00',comparative:'55.55'});
  assert.deepEqual(result.rows.find(row=>row.lineId==='vigente')?.amounts,{current:'95.95',comparative:'0.00'});
  assert.equal(result.totals.current?.result,'95.95');
  assert.equal(result.totals.comparative?.result,'55.55');
  assert.equal(result.validations.some(row=>row.code==='RESULT_MISMATCH'),false);
});

test('la consulta de mapeos toma únicamente la versión aprobada al corte del mismo tenant',async()=>{
  const db={async query(sql:string,args:unknown[]) {
    assert.match(sql,/tenant_id=\$1 .*status='APPROVED'.*effective_on<=\$2/s);
    assert.deepEqual(args,[tenantId,to,null]);
    return {rows:[{id:lineId,effectiveOn:from,payload:{entries:[]}}]};
  }} as unknown as PoolClient;
  assert.equal((await approvedMapping(db,tenantId,to))?.effectiveOn,from);
});

test('metas respetan sucursal y permisos y usan los mismos resultados en los tres formatos',async()=>{
  const db={async query(sql:string,args:unknown[]) {
    if (sql.includes('to_regclass')) return {rows:[{available:true}]};
    assert.deepEqual(args.slice(0,6),[tenantId,from,to,to,[branchId],['PLACEMENT','PORTFOLIO_GROWTH','DELINQUENCY']]);
    assert.match(sql,/g.branch_id=ANY\(\$5\)/);
    assert.match(sql,/100\*m.target\/a.actual/);
    assert.match(sql,/snapshots.end_known/);
    return {rows:[{branch:'Sucursal sintética',metric:'DELINQUENCY',formula:'PAR60',direction:'DOWN',currency:'DOP',
      actual:'4.75',target:'5.00',compliance:'105.26',__total:1}]};
  }} as unknown as PoolClient;
  const response=await readBranchGoals(db,{tenantId,userId,permissions:['loans.view'],role:'ADMIN',roleCode:'CUSTOM'},
    {mode:'BRANCH',branchId,canViewAll:false,allowedBranchIds:[branchId],branches:[]},
    {from,to,operationalDate:to,branchId,clientId:'',productId:'',userId:'',status:'',search:'',assignedOnly:false,currentUserId:userId},1,25);
  assert.equal(response.total,1);
  assert.equal(response.rows[0]?.direction,'Disminuir');
  for (const format of ['pdf','xlsx','csv'] as const) {
    const {buffer}=await renderDetailedReport({definition:REPORT_BY_CODE.get('BRANCH_INSTITUTIONAL_GOALS')!,
      rows:response.rows,summary:response.summary,organization:{name:'Sintética',currency:'DOP',timezone:'UTC'},
      period:{from,to,operationalDate:to},filters:{}},format);
    const body=format==='xlsx'?strFromU8(unzipSync(buffer)['xl/worksheets/sheet1.xml']!):buffer.toString(format==='pdf'?'latin1':'utf8');
    if (format==='xlsx') assert.match(body,/<v>1\.0526[0-9]*<\/v>/);
    else assert.match(body,/105[.,]26/);
  }
});

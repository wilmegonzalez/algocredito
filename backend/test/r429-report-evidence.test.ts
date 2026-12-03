import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { strFromU8, unzipSync } from 'fflate';
import { REPORT_BY_CODE } from '../src/modules/reports/report-catalog.js';
import { renderDetailedReport } from '../src/modules/reports/report-export.service.js';
import { reportRiskProposal } from '../src/modules/reports/report-risk-evidence.js';
import { readRiskDepositReport } from '../src/modules/reports/report-risk-balances.js';
import { readCollectionGoalReport } from '../src/modules/reports/report-goals-source.js';
import { readCrossLoanRecovery } from '../src/modules/reports/report-risk-recovery.js';
import { reportIsAvailable } from '../src/modules/reports/reports.service.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const branchId = '33333333-3333-4333-8333-333333333333';
const entity = '44444444-4444-4444-8444-444444444444';
const filter = { from:'2026-11-01',to:'2026-11-30',operationalDate:'2026-11-30',
  assignedOnly:true,currentUserId:userId,branchId,productId:'',userId:'',status:'',clientId:'',search:'' };
const base = { currency:'DOP',effectiveOn:'2026-11-01',evidenceFileId:entity,reason:'Evidencia de la institución' };

function stub(query: (sql: string, params: unknown[]) => Record<string, unknown>[]) {
  return { async query(sql: string, params: unknown[]) { return { rows: query(sql,params) }; } } as unknown as PoolClient;
}

test('participaciones exactas y únicas, límites monetarios y vínculos con contrato estricto', () => {
  const ownership = { ...base,kind:'OWNERSHIP',accountId:entity,
    participants:[{ clientId:tenantId,bps:3333 },{ clientId:userId,bps:6667 }] };
  assert.ok(reportRiskProposal.safeParse(ownership).success);
  assert.equal(reportRiskProposal.safeParse({...ownership,participants:[{clientId:tenantId,bps:9999}]}).success,false);
  assert.equal(reportRiskProposal.safeParse({...ownership,participants:[
    {clientId:userId,bps:5000},{clientId:userId,bps:5000}]}).success,false);
  const recovery = { ...base,kind:'RECOVERY',paymentId:entity,originInstallmentId:branchId,amount:'100.01',relation:'WORKOUT' };
  assert.equal(reportRiskProposal.safeParse(recovery).success,false);
  assert.ok(reportRiskProposal.safeParse({...recovery,workoutId:entity}).success);
  assert.equal(reportRiskProposal.safeParse({...recovery,relation:'SUBSTITUTION',amount:'1.001'}).success,false);
  assert.equal(reportRiskProposal.safeParse({...recovery,relation:'SUBSTITUTION',status:'APPROVED'}).success,false);
  const coverage = {...base,kind:'COVERAGE',amount:'100.00',bps:7500,excludedProducts:['SAVINGS']};
  assert.ok(reportRiskProposal.safeParse(coverage).success);
  assert.equal(reportRiskProposal.safeParse({...coverage,expiresOn:base.effectiveOn}).success,false);
});

test('captaciones usa un solo reparto del mayor por cuenta y redondea antes de la visibilidad', async () => {
  const db = stub((sql,params) => {
    if (sql.includes('to_regclass')) return [{available:true}];
    assert.deepEqual(params.slice(0,6),[tenantId,branchId,true,userId,false,filter.to]);
    assert.match(sql,/customer_account_ledger_balance_162\(a.tenant_id,a.id,\$6::date\)/);
    assert.match(sql,/ORDER BY remainder DESC,client_id/);
    assert.match(sql,/cents-sum\(base\) OVER/);
    assert.ok(sql.indexOf('split AS')<sql.indexOf('visible AS'));
    assert.match(sql,/AND \(NOT \$3 OR \(c.assigned_to/);
    return params.length===8
      ? [{holder:'A',currency:'DOP',balance:'0.03',share:'60.00'},{holder:'B',currency:'DOP',balance:'0.02',share:'40.00'}]
      : [{currency:'DOP',balance:'0.05',topOne:'60.00',topFive:'100.00',count:2}];
  });
  const report = await readRiskDepositReport(db,tenantId,filter,1,25,'individual');
  assert.equal(report?.total,2);
  assert.equal(report?.summary.find(item=>item.type==='money')?.value,'0.05');
  assert.deepEqual(report?.rows.map(row=>row.balance),['0.03','0.02']);
});

test('cobertura distingue política inexistente de importe cero y mantiene una sola base por persona', async () => {
  const db = stub((sql,params) => {
    if (sql.includes('to_regclass')) return [{available:true}];
    assert.match(sql,/greatest|least\(p.amount\*100,floor/);
    assert.match(sql,/excludedProducts/);
    assert.match(sql,/GROUP BY v.client_id,v.currency/);
    assert.match(sql,/p.expires_on>\$6::date/);
    return params.length===8
      ? [{holder:'A',currency:'DOP',balance:'295.19',insured:'150.00',uninsured:'145.19',coverage:'Parcialmente asegurado'}]
      : [{currency:'DOP',balance:'295.19',insured:'150.00',uninsured:'145.19',count:1},
        {currency:'USD',balance:'200.00',insured:null,uninsured:null,count:1}];
  });
  const report = await readRiskDepositReport(db,tenantId,{...filter,branchId:'',assignedOnly:false},1,25,'coverage');
  assert.equal(report?.total,2);
  assert.ok(report?.summary.some(item=>item.value==='Sin política vigente'));
  assert.ok(report?.summary.some(item=>item.value==='145.19'));
  assert.equal(await readRiskDepositReport(stub(()=>[{available:false}]),tenantId,filter,1,25,'coverage'),null);
});

test('recuperaciones exigen ambas sucursales, ambas asignaciones y el recibo vigente', async () => {
  const db = stub((sql,params) => {
    if (sql.includes('to_regclass')) return [{available:true}];
    assert.match(sql,/\$4=p.collection_branch_id AND \$4=d.servicing_branch_id AND \$4=o.servicing_branch_id/);
    assert.match(sql,/d.assigned_to=\$8 AND o.assigned_to=\$8/);
    assert.match(sql,/p.status='CONFIRMED' AND x.id IS NULL THEN e.amount ELSE 0/);
    assert.deepEqual(params.slice(0,4),[tenantId,filter.from,filter.to,branchId]);
    return params.length===12
      ? [{currency:'DOP',amount:'100.01',attributed:'0.00',status:'Imputación revertida'},
         {currency:'DOP',amount:'25.02',attributed:'25.02',status:'Imputación vigente'}]
      : [{currency:'DOP',approved:'125.03',attributed:'25.02',count:2}];
  });
  const report = await readCrossLoanRecovery(db,tenantId,filter,1,25);
  assert.equal(report.total,2);
  assert.deepEqual(report.summary.map(item=>item.value),['125.03','25.02']);
});

test('metas mantienen el cálculo guardado y filtran el capital con evidencia conocida al corte', async () => {
  const db = stub((sql) => {
    if (sql.includes('to_regclass')) return [{available:true}];
    assert.match(sql,/s.actual_value AS actual/);
    assert.match(sql,/e.decided_at<=s.calculated_at/);
    assert.match(sql,/x.decided_at<=s.calculated_at/);
    assert.match(sql,/analytical.historical_target_id/);
    return [{ name:'Meta de prueba',target:'500.00',actual:'250.00',crossLoanRecovery:'125.19',
      scopeType:'ORGANIZATION',metric:'PRINCIPAL_RECOVERED',__total:1 }];
  });
  const report = await readCollectionGoalReport(db,tenantId,filter,1,25,true);
  assert.equal(report.rows[0]?.percentage,50);
  assert.equal(report.rows[0]?.crossLoanRecovery,'125.19');
});

test('los lectores completos requieren el conjunto de permisos y los formatos comparten importes', async () => {
  for (const [code,permissions,row] of [
    ['CROSS_LOAN_RECOVERY',['collections.view','payments.view','loans.view'],
      {receipt:'REC-SYN-001',amount:'295.19',attributed:'295.19',currency:'DOP'}],
    ['SAVINGS_INSURED_COVERAGE',['accounts.view','accounting.view','branches.view-all','clients.view'],
      {holder:'AHORRISTA-SYN-001',balance:'295.19',insured:'295.19',uninsured:'0.00',currency:'DOP'}]
  ] as const) {
    const definition = REPORT_BY_CODE.get(code)!;
    const actor = {tenantId,userId,role:'ADMIN' as const,roleCode:'CUSTOM',permissions:[...permissions]};
    assert.ok(reportIsAvailable(actor,definition,true));
    permissions.forEach(missing=>assert.ok(!reportIsAvailable({...actor,permissions:actor.permissions.filter(item=>item!==missing)},definition,true)));
    for (const format of definition.exportFormats) {
      const { buffer } = await renderDetailedReport({
        definition,rows:[row],summary:[{type:'money',label:'Total por moneda',value:'295.19',currency:'DOP'}],
        organization:{ name:'Institución sintética',currency:'DOP',timezone:'UTC' },period:filter,filters:{}
      },format);
      const body = format==='xlsx' ? strFromU8(unzipSync(buffer)['xl/worksheets/sheet1.xml']!)
        : buffer.toString(format==='pdf' ? 'latin1' : 'utf8');
      assert.match(body,/295[.,]19/);
      if (format==='csv') assert.match(body,/Total por moneda/);
    }
  }
});

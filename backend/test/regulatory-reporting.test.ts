import test from 'node:test';
import assert from 'node:assert/strict';
import { cashWindows, regulatoryPolicy, rosDeadline, rteDeadline, type CashFact } from '../src/modules/compliance/regulatory-reporting.logic.js';

const policy = regulatoryPolicy.parse({schema:'regulatory-reporting-do-v1',applicability:'DO_GENERAL_155_17',
  calendar:{from:'2026-12-01',through:'2027-01-15',method:'WEEKENDS_AND_APPROVED_CLOSURES',closedDates:['2026-12-25']},
  rates:[{day:'2026-12-31',currency:'DOP',usdPerUnit:'0.02',source:'BCRD',reference:'Serie sintética autorizada'}]});

const fact=(ref:string,amount:string,occurredAt:string,currency='USD',day='2026-12-31'):CashFact=>
  ({ref,currency,amount,occurredAt,day,reversedAt:null,branchId:'test'});

test('RTE conserva el umbral inclusivo, el cruce de mes y las 24 horas exactas',()=>{
  const a=fact('a','8000','2026-12-31T13:00:00Z');
  const b=fact('b','7000','2027-01-01T13:00:00Z','USD','2027-01-01');
  const result=cashWindows([a,b,a],'2027-01',policy);
  assert.deepEqual(result.windows,[{fromIndex:0,throughIndex:1,usdTotal:'15000'}]);
  assert.equal(result.facts.length,2);
  assert.equal(cashWindows([a,{...b,occurredAt:'2027-01-01T13:00:00.000001Z'}],'2027-01',policy).windows.length,0);
  assert.equal(cashWindows([a,b],'2026-12',policy).windows.length,0);
  assert.equal(rteDeadline('2026-12'),'2027-01-10');
});

test('RTE no redondea hacia el umbral y conserva trazabilidad de equivalencias y reversos',()=>{
  const a=fact('a','749999.99','2026-12-31T13:00:00Z','DOP');
  assert.equal(cashWindows([a],'2026-12',policy).windows.length,0);
  const result=cashWindows([{...a,amount:'750000',reversedAt:'2027-01-01T17:43:00Z'}],'2026-12',policy);
  assert.equal(result.windows[0]?.usdTotal,'15000');
  assert.equal(result.facts[0]?.rate?.reference,'Serie sintética autorizada');
  assert.ok(result.facts[0]?.reversedAt);
  const mixed=cashWindows([a,fact('e','2','2026-12-31T13:05:00Z','EUR')],'2026-12',policy);
  assert.equal(mixed.complete,false);
  assert.deepEqual(mixed.missingRates,['2026-12-31:EUR']);
});

test('ROS cuenta cinco días hábiles desde realizado o intentado y se bloquea sin calendario cubierto',()=>{
  assert.equal(rosDeadline('2026-12-23',policy.calendar),'2026-12-31');
  assert.equal(rosDeadline('2027-01-14',policy.calendar),null);
  assert.equal(rosDeadline('2026-12-23'),null);
});

test('Política rechaza tasa cero o duplicada, proveedor no permitido y calendario incoherente',()=>{
  const rate=policy.rates[0]!;
  for (const rates of [[rate,rate],[{...rate,usdPerUnit:'0.00'}],[{...rate,source:'OTHER'}]]) {
    assert.equal(regulatoryPolicy.safeParse({...policy,rates}).success,false);
  }
  assert.equal(regulatoryPolicy.safeParse({...policy,calendar:{...policy.calendar,through:'2026-11-30'}}).success,false);
});

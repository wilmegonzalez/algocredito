import assert from 'node:assert/strict';
import test from 'node:test';
import { commandSchema, moduleSchema, modules, period, render, sequencePattern, validateFormat } from '../src/modules/numbering/numbering.rules.js';
test('formatos, variables, prefijos, sufijos y longitud', () => {
  for (const m of Object.values(modules)) validateFormat(m, m.maxLength);
  assert.equal(render('NOM-{YYYY}{MM}-{SEQ:8}', '2026-10-16', 42n), 'NOM-202610-00000042');
  assert.equal(render('X/{YY}{MM}{DD}/{SEQ:7}-Z', '2026-10-16', 7n), 'X/261016/0000007-Z');
  assert.equal(render('REC-{SEQ:10}', '2026-10-16', 1n), 'REC-0000000001');
  assert.equal(period('YEARLY', '2026-10-16'), '2026');
  assert.equal(period('MONTHLY', '2026-10-16'), '2026-10');
  assert.equal(period('NONE', '2026-10-16'), 'ALL');
});
test('rechaza duplicados previsibles, tokens inseguros y exceso de longitud', () => {
  for (const template of ['REC', '{SEQ:0}', '{SEQ:19}', '{SEQ:6}{SEQ:6}', '<script>{SEQ:6}', '{UNKNOWN}-{SEQ:6}'])
    assert.throws(() => validateFormat({ template, reset: 'NONE' }, 32));
  assert.throws(() => validateFormat({ template: 'REC-{SEQ:6}', reset: 'YEARLY' }, 32));
  assert.throws(() => validateFormat({ template: 'REC-{YY}-{SEQ:6}', reset: 'MONTHLY' }, 32));
  assert.throws(() => validateFormat({ template: 'X'.repeat(30) + '{SEQ:6}', reset: 'NONE' }, 32));
});
test('regex escapa literales y excluye los diez hexadecimales históricos', () => {
  const regex = new RegExp(sequencePattern('REC.{YYYY}-{SEQ:6}', '2026-10-16', true));
  assert.ok(regex.test('REC.2026-000001'));
  assert.ok(!regex.test('RECX2026-000001'));
  assert.ok(!regex.test('REC.2026-1234567890'));
});
test('consecutivo editable conserva precisión y exige fecha, entero positivo y límite real', () => {
  const base = {module:'RECEIPTS',template:'{SEQ:18}',reset:'NONE',revision:0};
  assert.equal(commandSchema.parse({...base,nextSequence:'999999999999999999',sequenceDate:'2026-10-16'}).nextSequence,'999999999999999999');
  for(const nextSequence of ['0','-1','1.5','1e6',' 12','01','1000000000000000000',5])
    assert.equal(commandSchema.safeParse({...base,nextSequence,sequenceDate:'2026-10-16'}).success,false);
  assert.equal(commandSchema.safeParse({...base,nextSequence:'10'}).success,false);
  assert.equal(commandSchema.safeParse({...base,nextSequence:'10',sequenceDate:'2026-02-30'}).success,false);
});
test('contratos admiten formato propio y respetan los 50 caracteres del campo existente', () => {
  assert.equal(moduleSchema.parse('CONTRACTS'),'CONTRACTS');
  const spec=(modules as Record<string,{maxLength:number}>).CONTRACTS!;
  assert.equal(spec.maxLength,50);
  const template='CONTRATO-'+'X'.repeat(23)+'{SEQ:18}';
  assert.equal(render(template,'2026-10-16',1n).length,50);
  validateFormat({template,reset:'NONE'},spec.maxLength);
  assert.throws(()=>validateFormat({template:'X'+template,reset:'NONE'},spec.maxLength));
});

test('socios: sucursal es formato visible, no un período ni otra secuencia',()=>{
 const format={template:'SOC-{YYYY}-{BRANCH}-{SEQ:6}',reset:'NONE' as const};
 validateFormat(format,60,'MEMBERS');assert.equal(render(format.template,'2026-11-02',2n,'NORTE'),'SOC-2026-NORTE-000002');
 assert.equal(period(format.reset,'2026-11-02'),'ALL');
 const pattern=new RegExp(sequencePattern(format.template,'2026-11-02'));assert.equal(pattern.exec('SOC-2026-NORTE-000002')?.[1],'000002');assert.equal(pattern.exec('SOC-2026-SUR-000003')?.[1],'000003');
 assert.throws(()=>validateFormat(format,60,'ACCOUNT_SAVINGS'));assert.throws(()=>validateFormat({template:'SOC-{SEQ:6}',reset:'YEARLY'},60,'MEMBERS'));
 assert.throws(()=>validateFormat({...format,template:'SOC-'+ 'X'.repeat(20)+'{BRANCH}-{SEQ:6}'},60,'MEMBERS'));
});

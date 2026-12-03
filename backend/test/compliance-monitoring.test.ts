import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amlConfiguration, amlStrategies } from '../src/modules/compliance/aml-rules.js';

test('AML exige parámetros y política por tipo; admite importes exactos y moneda explícita',() => {
  const base={strategy:'ACCUMULATION',currency:'DOP',kinds:['PAYMENT'],windowDays:5,minTotal:'123.45'};
  assert.equal(amlConfiguration.safeParse(base).success,true);
  assert.equal(amlConfiguration.safeParse({...base,minTotal:'0.00'}).success,false);
  assert.equal(amlConfiguration.safeParse({...base,currency:'*'}).success,false);
  assert.equal(amlConfiguration.safeParse({...base,kinds:['PAYMENT','PAYMENT']}).success,false);
  assert.equal(amlConfiguration.safeParse({...base,strategy:'STRUCTURING',maxIndividual:'500',minCount:3}).success,false);
  assert.equal(amlConfiguration.safeParse({...base,strategy:'STRUCTURING',minTotal:'9999999999999999.99',
    maxIndividual:'9999999999999999.98',minCount:2}).success,true);
  assert.equal(amlConfiguration.safeParse({...base,strategy:'PREPAYMENT',windowDays:1}).success,true);
  assert.equal(amlConfiguration.safeParse({...base,strategy:'THIRD_PARTY',windowDays:1,kinds:['BANK_DEPOSIT']}).success,true);
  assert.equal(amlConfiguration.safeParse({...base,strategy:'PROFILE_DEVIATION',bands:{UP_TO_25K:'50'}}).success,true);
  assert.equal(amlConfiguration.safeParse({...base,strategy:'ACTIVITY_SPIKE',multiplier:'2.35'}).success,true);
  assert.equal(amlConfiguration.safeParse({...base,strategy:'REGULATORY_THRESHOLD',regulatoryAggregation:'ACCUMULATED'}).success,true);
  assert.equal(amlConfiguration.safeParse({...base,strategy:'REGULATORY_THRESHOLD'}).success,false);
  assert.equal(amlConfiguration.safeParse({...base,periodic:{intervalDays:3,scanDays:2}}).success,false);
  for(const strategy of amlStrategies) assert.equal(amlConfiguration.safeParse({strategy}).success,false);
});

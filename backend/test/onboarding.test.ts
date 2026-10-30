import assert from 'node:assert/strict';
import test from 'node:test';
import { initialProgress, advanceProgress, requirements, type OnboardingFacts } from '../src/modules/onboarding/onboarding.rules.js';
const facts: OnboardingFacts = { name: 'Empresa', legalName: 'Empresa SRL', contactEmail: 'team@example.test', contactPhone: '8095550100', address: 'Calle 1', taxId: '130862346', activeBranches: 1, mainBranchName: 'Principal', activeMembers: 1, activeOwners: 1, roles: 4 };
test('onboarding conserva avances, omite opcionales y termina sin crear recursos', () => {
  let state = initialProgress();
  for(const step of ['WELCOME', 'COMPANY', 'BRANCHES'] as const)
    state = advanceProgress(state, { action: 'NEXT', step, revision: state.revision }, facts);
  for(const step of ['TEAM', 'SETTINGS'] as const)
    state = advanceProgress(state, { action: 'SKIP', step, revision: state.revision }, facts);
  state = advanceProgress(state, { action: 'COMPLETE', revision: state.revision }, facts);
  assert.ok(state.completedAt);
  assert.deepEqual(state.skipped, ['TEAM', 'SETTINGS']);
  assert.deepEqual(advanceProgress(state, { action: 'COMPLETE', revision: 0 }, facts), state);
});
test('no confirma datos faltantes ni permite omitir empresa, y protege concurrencia', () => {
  const state = advanceProgress(initialProgress(), { action: 'NEXT', step: 'WELCOME', revision: 0 }, facts);
  assert.throws(() => advanceProgress(state, { action: 'NEXT', step: 'COMPANY', revision: 1 }, { ...facts, address: null }), /Completa/);
  assert.throws(() => advanceProgress(state, { action: 'SKIP', step: 'COMPANY', revision: 1 }, facts), /opcional/);
  assert.throws(() => advanceProgress(state, { action: 'GO', step: 'TEAM', revision: 0 }, facts), /actualizó/);
  assert.throws(() => advanceProgress(state, { action: 'COMPLETE', revision: 1 }, facts), /Revisa/);
  assert.deepEqual(advanceProgress(state, { action: 'NEXT', step: 'WELCOME', revision: 0 }, facts), state);
});


test('operadora pendiente bloquea el paso de empresa sin exigir ahorro ni Caja',()=>{
 const incomplete={...facts,operatorSetupReady:false};
 assert.equal(requirements(incomplete).company,false);
 const current={...initialProgress(),step:'COMPANY' as const,reviewed:['WELCOME' as const]};
 assert.throws(()=>advanceProgress(current,{action:'NEXT',step:'COMPANY',revision:0},incomplete),{code:'ONBOARDING_OPERATOR_SETUP_REQUIRED'});
 assert.equal(requirements({...facts,operatorSetupReady:true}).company,true);
});

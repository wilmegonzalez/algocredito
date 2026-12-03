import assert from 'node:assert/strict';
import test from 'node:test';
import {
  grantsPermission, DEFAULT_TENANT_ROLES, OWNER_ONLY_GRANT_PERMISSIONS, PERMISSION_DEPENDENCIES, PERMISSION_KEYS
} from '../src/core/security/permissions.js';
import { investigationProcedure } from '../src/modules/compliance/investigation-policy.js';
import { obligationApplicability } from '../src/modules/compliance/compliance.service.js';

const COMPLIANCE = PERMISSION_KEYS.filter((key) => key.startsWith('compliance.'));

test('Cumplimiento: los permisos solo los concede el propietario y ningún rol de sistema los recibe', () => {
  const c3 = ['compliance.screening.view', 'compliance.screening.run', 'compliance.screening.review',
    'compliance.pep.manage', 'compliance.pep.approve'];
  const c5 = ['compliance.investigations.view','compliance.investigations.manage','compliance.investigations.decide'];
  const c6 = ['compliance.reports.view','compliance.reports.prepare','compliance.reports.approve','compliance.reports.export'];
  const c7=['compliance.program.manage','compliance.program.review'];
  assert.equal(COMPLIANCE.length, 7 + c3.length + c5.length + c6.length + c7.length);
  for (const key of c3) assert.ok(COMPLIANCE.some(permission => permission === key));
  for (const key of COMPLIANCE) {
    assert.ok(OWNER_ONLY_GRANT_PERMISSIONS.includes(key), `${key} debe ser solo del propietario`);
    if (c3.includes(key)) {
      assert.deepEqual(PERMISSION_DEPENDENCIES[key], key === 'compliance.screening.view'
        ? ['clients.compliance.view'] : ['compliance.screening.view','clients.compliance.view']);
    } else if (c5.includes(key)) {
      assert.deepEqual(PERMISSION_DEPENDENCIES[key], key === c5[0]
        ? ['compliance.view','branches.view-all'] : ['compliance.investigations.view']);
      assert.equal(grantsPermission(['*'],key),false);
      assert.equal(grantsPermission([key],key),true);
    } else if (c6.includes(key)) {
      assert.deepEqual(PERMISSION_DEPENDENCIES[key],key===c6[0]
        ? ['compliance.view','branches.view-all'] : ['compliance.reports.view']);
      assert.equal(grantsPermission(['*'],key),false);
    } else if (c7.includes(key)) {
      assert.deepEqual(PERMISSION_DEPENDENCIES[key],['compliance.view','branches.view-all']);
      assert.equal(grantsPermission(['*'],key),false);
      assert.equal(grantsPermission([key],key),true);
    } else if (key !== 'compliance.view') assert.deepEqual(PERMISSION_DEPENDENCIES[key], ['compliance.view']);
  }
  for (const role of DEFAULT_TENANT_ROLES.filter((r) => !r.isOwner)) {
    assert.ok(!(role.permissions as readonly string[]).some((p) => p.startsWith('compliance.')), `${role.code} no recibe Cumplimiento`);
  }
});

test('C5: los procedimientos son explícitos y no agregan acciones ni severidades predeterminadas', () => {
  const base = { schema:'investigation-procedure-v1',actions:[],severities:{},allowDeadline:false };
  assert.deepEqual(investigationProcedure.parse(base),base);
  assert.equal(investigationProcedure.safeParse({...base,actions:['FREEZE']}).success,false);
  assert.equal(investigationProcedure.safeParse({...base,actions:['CLOSE','CLOSE']}).success,false);
  assert.equal(investigationProcedure.safeParse({...base,severities:{HIGH:''}}).success,false);
});

const catalog = [
  { code: 'A', title: '', legalReference: '', kind: 'LEGAL', verificationStatus: 'VERIFIED', institutionTypes: null, plannedPhase: 'C1' },
  { code: 'B', title: '', legalReference: '', kind: 'SECTORIAL', verificationStatus: 'PENDING_CONFIRMATION', institutionTypes: null, plannedPhase: 'C6' },
  { code: 'C', title: '', legalReference: '', kind: 'SECTORIAL', verificationStatus: 'VERIFIED', institutionTypes: ['SAVINGS_CREDIT_COOPERATIVE'], plannedPhase: 'C7' }
];
const profile = (institutionType: string, obligatedStatus: string) => ({
  id: 'p', version: 1, status: 'APPROVED', jurisdiction: 'DO', institutionType, obligatedStatus, statutoryStatus: 'LISTED', proposedBy: 'u'
});

test('Cumplimiento: ninguna obligación se activa sin perfil, sin condición determinada o pendiente de confirmar', () => {
  assert.deepEqual(obligationApplicability(catalog, undefined).map((o) => o.applicability), ['PROFILE_PENDING', 'PROFILE_PENDING', 'PROFILE_PENDING']);
  assert.ok(obligationApplicability(catalog, profile('PRIVATE_LENDER', 'UNDETERMINED')).every((o) => o.applicability === 'PENDING_DETERMINATION'));
  assert.ok(obligationApplicability(catalog, profile('PRIVATE_LENDER', 'NOT_OBLIGATED')).every((o) => o.applicability === 'NOT_APPLICABLE_DECLARED'));
  const pawn = obligationApplicability(catalog, profile('PAWNSHOP', 'OBLIGATED'));
  assert.deepEqual(pawn.map((o) => [o.applicability, o.availability]),
    [['APPLICABLE', 'AVAILABLE'], ['PENDING_CONFIRMATION', 'PLANNED'], ['NOT_APPLICABLE', 'PLANNED']]);
  const coop = obligationApplicability(catalog, profile('SAVINGS_CREDIT_COOPERATIVE', 'OBLIGATED'));
  assert.equal(coop[2]!.applicability, 'APPLICABLE');
});

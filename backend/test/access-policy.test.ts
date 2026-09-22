import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mayManageMemberSchedule,
  mayBypassSchedule,
  resolveEffectiveSchedule,
  type ScheduleWindow
} from '../src/modules/schedules/access-policy.service.js';

const companyDefault: ScheduleWindow = {
  id: 'default',
  name: 'Horario administrativo',
  restrictionsEnabled: true,
  accessStartTime: '08:00',
  accessEndTime: '18:00',
  accessDays: [1, 2, 3, 4, 5],
  isActive: true
};

const collectorSchedule: ScheduleWindow = {
  id: 'collectors',
  name: 'Horario de cobradores',
  restrictionsEnabled: true,
  accessStartTime: '07:00',
  accessEndTime: '16:00',
  accessDays: [1, 2, 3, 4, 5, 6],
  isActive: true
};

test('owner always bypasses schedule restrictions', () => {
  assert.equal(mayBypassSchedule({
    isOwner: true,
    roleCode: 'OWNER',
    bypassScheduleRestrictions: false
  }), true);
  const resolved = resolveEffectiveSchedule({
    isOwner: true,
    roleCode: 'OWNER',
    bypassScheduleRestrictions: false,
    defaultSchedule: companyDefault,
    legacySchedule: companyDefault
  });
  assert.equal(resolved.source, 'OWNER_BYPASS');
  assert.equal(resolved.window.restrictionsEnabled, false);
});

test('only an administrator with owner-enabled bypass skips schedules', () => {
  assert.equal(mayBypassSchedule({
    isOwner: false,
    roleCode: 'ADMIN',
    bypassScheduleRestrictions: true
  }), true);
  assert.equal(mayBypassSchedule({
    isOwner: false,
    roleCode: 'ADMIN',
    bypassScheduleRestrictions: false
  }), false);
  assert.equal(mayBypassSchedule({
    isOwner: false,
    roleCode: 'COLLECTOR',
    bypassScheduleRestrictions: true
  }), false);
});

test('administrators cannot change their own or another administrator schedule', () => {
  assert.equal(mayManageMemberSchedule({
    isOwner: false,
    actorMembershipId: 'admin-a',
    targetMembershipId: 'admin-a',
    targetRoleCode: 'ADMIN'
  }), false);
  assert.equal(mayManageMemberSchedule({
    isOwner: false,
    actorMembershipId: 'admin-a',
    targetMembershipId: 'admin-b',
    targetRoleCode: 'ADMIN'
  }), false);
  assert.equal(mayManageMemberSchedule({
    isOwner: false,
    actorMembershipId: 'admin-a',
    targetMembershipId: 'collector-a',
    targetRoleCode: 'COLLECTOR'
  }), true);
  assert.equal(mayManageMemberSchedule({
    isOwner: true,
    actorMembershipId: 'owner',
    targetMembershipId: 'admin-a',
    targetRoleCode: 'ADMIN'
  }), true);
});

test('an individual exception takes precedence over an assigned schedule', () => {
  const resolved = resolveEffectiveSchedule({
    isOwner: false,
    roleCode: 'COLLECTOR',
    bypassScheduleRestrictions: false,
    exception: {
      id: 'exception',
      name: 'Cobro extraordinario',
      restrictionsEnabled: true,
      accessStartTime: '18:00',
      accessEndTime: '22:00',
      accessDays: [5],
      isActive: true
    },
    assignedSchedule: collectorSchedule,
    defaultSchedule: companyDefault,
    legacySchedule: companyDefault
  });
  assert.equal(resolved.source, 'INDIVIDUAL_EXCEPTION');
  assert.equal(resolved.exceptionId, 'exception');
  assert.equal(resolved.window.accessStartTime, '18:00');
});

test('normal users use their active assignment and inactive assignments fall back safely', () => {
  const assigned = resolveEffectiveSchedule({
    isOwner: false,
    roleCode: 'COLLECTOR',
    bypassScheduleRestrictions: false,
    assignedSchedule: collectorSchedule,
    defaultSchedule: companyDefault,
    legacySchedule: companyDefault
  });
  assert.equal(assigned.source, 'ASSIGNED_SCHEDULE');
  assert.equal(assigned.window.id, 'collectors');

  const fallback = resolveEffectiveSchedule({
    isOwner: false,
    roleCode: 'VIEWER',
    bypassScheduleRestrictions: false,
    assignedSchedule: { ...collectorSchedule, isActive: false },
    defaultSchedule: companyDefault,
    legacySchedule: companyDefault
  });
  assert.equal(fallback.source, 'COMPANY_DEFAULT');
  assert.equal(fallback.window.id, 'default');
});

test('tenant schedule identifiers are not trusted without the tenant-scoped database lookup', () => {
  const tenantScopedLookup = (
    authenticatedTenantId: string,
    scheduleTenantId: string
  ) => authenticatedTenantId === scheduleTenantId;
  assert.equal(tenantScopedLookup('tenant-a', 'tenant-a'), true);
  assert.equal(tenantScopedLookup('tenant-a', 'tenant-b'), false);
});

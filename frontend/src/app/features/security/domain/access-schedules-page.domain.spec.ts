import type {
  AccessSchedule,
  AccessScheduleException,
  TeamMember
} from '../models/security.models';
import {
  accessScheduleDateValue,
  createAccessScheduleExceptionForm,
  createAccessScheduleForm,
  createEmptyAccessScheduleExceptionForm,
  createEmptyAccessScheduleForm
} from './access-schedules-page.factories';
import {
  ACCESS_SCHEDULE_WEEK_DAYS,
  accessScheduleDaysLabel,
  accessScheduleMemberInitials
} from './access-schedules-page.labels';
import {
  accessScheduleApiErrorMessage,
  accessScheduleAssignmentId,
  accessScheduleById,
  accessScheduleExceptionPayload,
  accessScheduleExceptionsAfterSave,
  accessSchedulePayload,
  activeAccessSchedules,
  toggleAccessScheduleDay
} from './access-schedules-page.mappers';
import {
  accessScheduleExceptionFormRequirement,
  accessScheduleFormRequirement,
  canAssignAccessSchedule,
  canManageAccessScheduleExceptions
} from './access-schedules-page.validators';

describe('access schedules page factories', () => {
  it('crea horarios nuevos con días laborables independientes', () => {
    const first = createEmptyAccessScheduleForm();
    const second = createEmptyAccessScheduleForm();
    first.accessDays.push(6);

    expect(second).toEqual({
      name: '',
      description: '',
      restrictionsEnabled: true,
      accessStartTime: '08:00',
      accessEndTime: '18:00',
      accessDays: [1, 2, 3, 4, 5],
      allowHolidays: true
    });
  });

  it('mapea un horario editable sin compartir la selección de días', () => {
    const schedule = buildSchedule({
      description: undefined,
      accessDays: [2, 4, 6],
      allowHolidays: false
    });
    const form = createAccessScheduleForm(schedule);
    form.accessDays.push(7);

    expect(form).toEqual({
      name: 'Horario operativo',
      description: '',
      restrictionsEnabled: true,
      accessStartTime: '08:00',
      accessEndTime: '18:00',
      accessDays: [2, 4, 6, 7],
      allowHolidays: false
    });
    expect(schedule.accessDays).toEqual([2, 4, 6]);
  });

  it('crea la excepción con fechas locales deterministas y siete días', () => {
    const today = new Date(2026, 6, 30, 23, 45, 0);
    const first = createEmptyAccessScheduleExceptionForm(today);
    const second = createEmptyAccessScheduleExceptionForm(today);
    first.accessDays.push(6);

    expect(accessScheduleDateValue(today)).toBe('2026-07-30');
    expect(second).toEqual({
      name: '',
      reason: '',
      validFrom: '2026-07-30',
      validUntil: '2026-08-06',
      accessStartTime: '08:00',
      accessEndTime: '18:00',
      accessDays: [1, 2, 3, 4, 5],
      allowHolidays: true
    });
  });

  it('mapea una excepción usando solo la fecha y clona sus días', () => {
    const exception = buildException({
      reason: undefined,
      validFrom: '2026-07-30T00:00:00.000Z',
      validUntil: '2026-08-06T00:00:00.000Z',
      accessDays: [1, 3, 5],
      allowHolidays: false
    });
    const form = createAccessScheduleExceptionForm(exception);
    form.accessDays.push(7);

    expect(form).toEqual({
      name: 'Operativo especial',
      reason: '',
      validFrom: '2026-07-30',
      validUntil: '2026-08-06',
      accessStartTime: '09:00',
      accessEndTime: '15:00',
      accessDays: [1, 3, 5, 7],
      allowHolidays: false
    });
    expect(exception.accessDays).toEqual([1, 3, 5]);
  });
});

describe('access schedules page mappers', () => {
  it('conserva el payload restringido y fuerza la política de feriados vigente', () => {
    const form = createEmptyAccessScheduleForm();
    form.allowHolidays = false;
    const payload = accessSchedulePayload(form);

    expect(payload).toEqual({ ...form, allowHolidays: true });
    expect(payload.accessDays).toBe(form.accessDays);
    expect(form.allowHolidays).toBeFalse();
  });

  it('envía todos los días cuando el horario no tiene restricciones', () => {
    const form = {
      ...createEmptyAccessScheduleForm(),
      restrictionsEnabled: false,
      accessDays: []
    };

    expect(accessSchedulePayload(form)).toEqual({
      ...form,
      accessDays: [1, 2, 3, 4, 5, 6, 7],
      allowHolidays: true
    });
    expect(form.accessDays).toEqual([]);
  });

  it('mapea la excepción sin alterar campos y fuerza allowHolidays', () => {
    const form = createEmptyAccessScheduleExceptionForm(
      new Date(2026, 6, 30, 12)
    );
    form.allowHolidays = false;
    const payload = accessScheduleExceptionPayload(form);

    expect(payload).toEqual({ ...form, allowHolidays: true });
    expect(payload.accessDays).toBe(form.accessDays);
    expect(form.allowHolidays).toBeFalse();
  });

  it('filtra, localiza y normaliza horarios sin cambiar el orden', () => {
    const active = buildSchedule({ id: 'active', isActive: true });
    const inactive = buildSchedule({ id: 'inactive', isActive: false });
    const schedules = [inactive, active];

    expect(activeAccessSchedules(schedules)).toEqual([active]);
    expect(accessScheduleById(schedules, 'active')).toBe(active);
    expect(accessScheduleById(schedules, 'missing')).toBeUndefined();
    expect(accessScheduleAssignmentId('active')).toBe('active');
    expect(accessScheduleAssignmentId('')).toBeNull();
  });

  it('reemplaza o antepone excepciones como el flujo de guardado', () => {
    const first = buildException({ id: 'exception-1' });
    const second = buildException({ id: 'exception-2' });
    const saved = buildException({ id: 'exception-1', name: 'Actualizada' });
    const created = buildException({ id: 'exception-3' });

    expect(accessScheduleExceptionsAfterSave([first, second], saved, true))
      .toEqual([saved, second]);
    expect(accessScheduleExceptionsAfterSave([first, second], created, false))
      .toEqual([created, first, second]);
  });

  it('agrega, elimina y ordena días sin mutar la selección recibida', () => {
    const days = [5, 1, 3];

    expect(toggleAccessScheduleDay(days, 2, true)).toEqual([1, 2, 3, 5]);
    expect(toggleAccessScheduleDay(days, 3, true)).toEqual([1, 3, 5]);
    expect(toggleAccessScheduleDay(days, 3, false)).toEqual([1, 5]);
    expect(toggleAccessScheduleDay([1, 1, 2], 1, false)).toEqual([1, 2]);
    expect(days).toEqual([5, 1, 3]);
  });

  it('prioriza el mensaje del API y conserva el fallback', () => {
    expect(accessScheduleApiErrorMessage(
      { error: { message: 'Horario bloqueado.' } },
      'Error alterno.'
    )).toBe('Horario bloqueado.');
    expect(accessScheduleApiErrorMessage({}, 'Error alterno.'))
      .toBe('Error alterno.');
  });
});

describe('access schedules page validators', () => {
  it('exige días solo donde el formulario vigente los requiere', () => {
    const schedule = {
      ...createEmptyAccessScheduleForm(),
      accessDays: [] as number[]
    };
    expect(accessScheduleFormRequirement(schedule))
      .toBe('Selecciona al menos un día permitido.');
    expect(accessScheduleFormRequirement({
      ...schedule,
      restrictionsEnabled: false
    })).toBe('');

    const exception = {
      ...createEmptyAccessScheduleExceptionForm(new Date(2026, 6, 30)),
      accessDays: [] as number[]
    };
    expect(accessScheduleExceptionFormRequirement(exception))
      .toBe('Selecciona al menos un día permitido.');
    exception.accessDays.push(1);
    expect(accessScheduleExceptionFormRequirement(exception)).toBe('');
  });

  it('respeta la propiedad, la política de horario y la autoedición', () => {
    const collector = buildMember({ id: 'collector', roleCode: 'COLLECTOR' });
    const admin = buildMember({ id: 'admin', roleCode: 'ROL_PERSONALIZADO', ownerManagedSchedule: true });
    const owner = buildMember({ id: 'owner', roleCode: 'NOMBRE_HEREDADO', isTenantOwner: true });

    expect(canManageAccessScheduleExceptions(
      collector,
      true,
      false,
      'current'
    )).toBeTrue();
    expect(canManageAccessScheduleExceptions(
      collector,
      true,
      false,
      'collector'
    )).toBeFalse();
    expect(canManageAccessScheduleExceptions(
      admin,
      true,
      false,
      'current'
    )).toBeFalse();
    expect(canManageAccessScheduleExceptions(
      admin,
      true,
      true,
      'owner'
    )).toBeTrue();
    expect(canManageAccessScheduleExceptions(
      owner,
      true,
      true,
      'owner'
    )).toBeFalse();
    expect(canManageAccessScheduleExceptions(
      collector,
      false,
      true,
      'owner'
    )).toBeFalse();
  });

  it('respeta la propiedad y la política de horario al asignar', () => {
    const collector = buildMember({ roleCode: 'COLLECTOR' });
    const admin = buildMember({ roleCode: 'ROL_PERSONALIZADO', ownerManagedSchedule: true });
    const owner = buildMember({ roleCode: 'NOMBRE_HEREDADO', isTenantOwner: true });

    expect(canAssignAccessSchedule(collector, true, false)).toBeTrue();
    expect(canAssignAccessSchedule(admin, true, false)).toBeFalse();
    expect(canAssignAccessSchedule(admin, true, true)).toBeTrue();
    expect(canAssignAccessSchedule(owner, true, true)).toBeFalse();
    expect(canAssignAccessSchedule(collector, false, true)).toBeFalse();
  });
});

describe('access schedules page labels', () => {
  it('conserva el catálogo semanal y ordena sus etiquetas', () => {
    expect(ACCESS_SCHEDULE_WEEK_DAYS).toEqual([
      { value: 1, short: 'Lun' },
      { value: 2, short: 'Mar' },
      { value: 3, short: 'Mié' },
      { value: 4, short: 'Jue' },
      { value: 5, short: 'Vie' },
      { value: 6, short: 'Sáb' },
      { value: 7, short: 'Dom' }
    ]);
    expect(accessScheduleDaysLabel([7, 1, 3])).toBe('Lun, Mié, Dom');
    expect(accessScheduleDaysLabel([])).toBe('');
  });

  it('conserva las iniciales visibles del miembro', () => {
    expect(accessScheduleMemberInitials('Ana María Pérez')).toBe('AM');
    expect(accessScheduleMemberInitials('Luis')).toBe('L');
  });
});

function buildSchedule(
  overrides: Partial<AccessSchedule> = {}
): AccessSchedule {
  return {
    id: 'schedule-1',
    name: 'Horario operativo',
    description: 'Horario general',
    restrictionsEnabled: true,
    accessStartTime: '08:00',
    accessEndTime: '18:00',
    accessDays: [1, 2, 3, 4, 5],
    allowHolidays: true,
    isActive: true,
    isDefault: false,
    memberCount: 0,
    createdAt: '2026-07-30T12:00:00.000Z',
    updatedAt: '2026-07-30T12:00:00.000Z',
    ...overrides
  };
}

function buildException(
  overrides: Partial<AccessScheduleException> = {}
): AccessScheduleException {
  return {
    id: 'exception-1',
    membershipId: 'member-1',
    name: 'Operativo especial',
    reason: 'Cobro extraordinario',
    validFrom: '2026-07-30',
    validUntil: '2026-08-06',
    accessStartTime: '09:00',
    accessEndTime: '15:00',
    accessDays: [1, 2, 3, 4, 5],
    allowHolidays: true,
    isActive: true,
    createdAt: '2026-07-30T12:00:00.000Z',
    updatedAt: '2026-07-30T12:00:00.000Z',
    ...overrides
  };
}

function buildMember(overrides: Partial<TeamMember> = {}): TeamMember {
  return {
    id: 'member-1',
    userId: 'user-1',
    name: 'Ana Pérez',
    firstName: 'Ana',
    lastName: 'Pérez',
    username: 'ana.perez',
    email: 'ana@example.com',
    role: 'COLLECTOR',
    roleId: 'role-1',
    roleCode: 'COLLECTOR',
    roleName: 'Cobrador',
    permissions: [],
    createdAt: '2026-07-30T12:00:00.000Z',
    isActive: true,
    mustChangePassword: false,
    mfaEnabled: false,
    bypassScheduleRestrictions: false,
    operationalType: 'GENERAL',
    ...overrides
  };
}

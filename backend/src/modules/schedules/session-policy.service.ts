export const DEFAULT_SESSION_DURATION_MINUTES = 240;
export const MIN_SESSION_DURATION_MINUTES = 15;
export const MAX_SESSION_DURATION_MINUTES = 1440;

const WEEKDAY_NUMBER: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7
};

export interface SessionPolicy {
  timezone: string;
  maxSessionDurationMinutes: number;
  preferredSessionDurationMinutes: number;
  accessScheduleEnabled: boolean;
  accessStartTime: string;
  accessEndTime: string;
  accessDays: number[];
}

export interface SessionPolicyEvaluation {
  allowed: boolean;
  effectiveDurationMinutes: number;
  expiresAt: Date | null;
  expiresInSeconds: number;
  localWeekday: number;
  localTime: string;
}

function timeToSeconds(value: string): number {
  const [hour = '0', minute = '0', second = '0'] = value.split(':');
  return Number(hour) * 3600 + Number(minute) * 60 + Number(second);
}

function previousWeekday(day: number): number {
  return day === 1 ? 7 : day - 1;
}

function localClock(now: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const weekday = WEEKDAY_NUMBER[values.weekday ?? ''];
  if (!weekday) {
    throw new Error(`No se pudo interpretar el día local para ${timezone}.`);
  }
  const hour = Number(values.hour);
  const minute = Number(values.minute);
  const second = Number(values.second);
  return {
    weekday,
    seconds: hour * 3600 + minute * 60 + second,
    time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  };
}

export function evaluateSessionPolicy(
  policy: SessionPolicy,
  now = new Date()
): SessionPolicyEvaluation {
  const effectiveDurationMinutes = Math.min(
    Math.max(policy.preferredSessionDurationMinutes, MIN_SESSION_DURATION_MINUTES),
    policy.maxSessionDurationMinutes,
    MAX_SESSION_DURATION_MINUTES
  );
  const clock = localClock(now, policy.timezone);
  let scheduleSecondsRemaining = Number.POSITIVE_INFINITY;
  let allowed = true;

  if (policy.accessScheduleEnabled) {
    const allowedDays = new Set(policy.accessDays);
    const start = timeToSeconds(policy.accessStartTime);
    const end = timeToSeconds(policy.accessEndTime);
    allowed = false;

    if (start < end) {
      if (
        allowedDays.has(clock.weekday)
        && clock.seconds >= start
        && clock.seconds < end
      ) {
        allowed = true;
        scheduleSecondsRemaining = end - clock.seconds;
      }
    } else {
      if (allowedDays.has(clock.weekday) && clock.seconds >= start) {
        allowed = true;
        scheduleSecondsRemaining = 86_400 - clock.seconds + end;
      } else if (
        allowedDays.has(previousWeekday(clock.weekday))
        && clock.seconds < end
      ) {
        allowed = true;
        scheduleSecondsRemaining = end - clock.seconds;
      }
    }
  }

  if (!allowed) {
    return {
      allowed: false,
      effectiveDurationMinutes,
      expiresAt: null,
      expiresInSeconds: 0,
      localWeekday: clock.weekday,
      localTime: clock.time
    };
  }

  const expiresInSeconds = Math.max(
    1,
    Math.floor(Math.min(
      effectiveDurationMinutes * 60,
      scheduleSecondsRemaining
    ))
  );

  return {
    allowed: true,
    effectiveDurationMinutes,
    expiresAt: new Date(now.getTime() + expiresInSeconds * 1000),
    expiresInSeconds,
    localWeekday: clock.weekday,
    localTime: clock.time
  };
}

export class AccessScheduleError extends Error {
  readonly status = 403;
  readonly code = 'ACCESS_OUTSIDE_SCHEDULE';
  readonly details: Record<string, unknown>;

  constructor(
    policy: SessionPolicy,
    evaluation: SessionPolicyEvaluation,
    metadata: Record<string, unknown> = {}
  ) {
    super(
      `El acceso está fuera del horario autorizado por la empresa (${policy.accessStartTime.slice(0, 5)}–${policy.accessEndTime.slice(0, 5)}, ${policy.timezone}).`
    );
    this.name = 'AccessScheduleError';
    this.details = {
      timezone: policy.timezone,
      accessStartTime: policy.accessStartTime.slice(0, 5),
      accessEndTime: policy.accessEndTime.slice(0, 5),
      accessDays: policy.accessDays,
      localWeekday: evaluation.localWeekday,
      localTime: evaluation.localTime,
      ...metadata
    };
  }
}

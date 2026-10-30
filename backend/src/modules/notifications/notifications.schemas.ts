import { z } from 'zod';
import { NOTIFICATION_EVENT_TYPES } from './notification-events.js';

export const notificationListSchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(5).max(50).default(15),
  unreadOnly: z.enum(['true', 'false']).default('false'),
  category: z.enum(['ACTION', 'INFO', 'SYSTEM']).optional()
}).strict();

const simpleAudience = z.object({
  type: z.enum(['OWNER', 'ADMIN', 'ASSIGNED_COLLECTOR', 'AFFECTED_USER', 'ACTOR'])
}).strict();
const roleAudience = z.object({
  type: z.literal('ROLE'),
  roleId: z.string().guid('Invalid uuid')
}).strict();
const userAudience = z.object({
  type: z.literal('USER'),
  userId: z.string().guid('Invalid uuid')
}).strict();

export const notificationSettingSchema = z.object({
  enabled: z.boolean(),
  mandatory: z.boolean(),
  advanceDays: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(90),
  audiences: z.array(
    z.discriminatedUnion('type', [simpleAudience, roleAudience, userAudience])
  ).min(1).max(30)
}).strict().superRefine((data, context) => {
  if (data.mandatory && !data.enabled) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['enabled'],
      message: 'Un evento obligatorio debe permanecer habilitado.'
    });
  }
  const unique = new Set(data.audiences.map((audience) =>
    audience.type === 'ROLE'
      ? `ROLE:${audience.roleId}`
      : audience.type === 'USER'
        ? `USER:${audience.userId}`
        : audience.type
  ));
  if (unique.size !== data.audiences.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['audiences'],
      message: 'No repitas destinatarios.'
    });
  }
});

export const notificationPreferenceSchema = z.object({
  enabled: z.boolean()
}).strict();

export const notificationEventTypeSchema = z.enum(NOTIFICATION_EVENT_TYPES);
export const notificationIdSchema = z.string().guid('Invalid uuid');

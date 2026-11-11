export {
  resetMemberPasswordSchema,
  teamMemberSchema,
  teamMemberUpdateSchema,
  transferOwnershipSchema
} from '../../shared/http/request-helpers.js';

import { z } from 'zod';
import { dateText, reasonText, uuid } from '../../shared/http/request-helpers.js';

export const operationalFunctionChangeSchema = z.object({
  functionCode: z.enum(['GENERAL', 'CASHIER', 'CASH_OFFICER', 'BUSINESS_OFFICER']),
  branchId: uuid.nullable().optional(),
  effectiveFrom: dateText,
  effectiveUntil: dateText.nullable().optional(),
  reason: reasonText(1000)
}).strict().superRefine((data, context) => {
  if (data.functionCode === 'GENERAL' && data.branchId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['branchId'], message: 'General no usa sucursal operativa.' });
  }
  if (['CASHIER', 'CASH_OFFICER'].includes(data.functionCode) && !data.branchId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['branchId'], message: 'La sucursal es obligatoria para esta función.' });
  }
  if (data.effectiveUntil && data.effectiveUntil < data.effectiveFrom) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['effectiveUntil'], message: 'La vigencia hasta no puede ser anterior a la vigencia desde.' });
  }
});

/** La relación se identifica por la ruta; no admite cambios de perfil encubiertos. */
export const roleMembershipMutationSchema = z.object({}).strict();

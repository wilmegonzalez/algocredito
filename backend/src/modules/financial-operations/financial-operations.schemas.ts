import { sensitiveReasonText } from '../../shared/http/request-helpers.js';
import { z } from 'zod';

export const reversalSchema = z.object({
  reason: sensitiveReasonText(1000)
}).strict();

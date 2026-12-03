import { createHash } from 'node:crypto';
import { z } from 'zod';

export const scheduleBranchLimit = 20;
export const scheduleBranches = z.array(z.uuid().toLowerCase())
  .min(1).max(scheduleBranchLimit)
  .refine(branchIds => new Set(branchIds).size === branchIds.length);

/**
 * The first row reserves the caller key in the existing tenant-scoped PK.
 * Sibling IDs bind that key to the complete unordered branch selection.
 */
export function scheduleIds(key: string, branchIds: readonly string[]) {
  const branches = [...branchIds].sort();
  return branches.map((branchId, index) => {
    if (index === 0) return { branchId, id: key };
    const hex = createHash('sha256')
      .update(JSON.stringify(['report-schedule-batch', key, branches, branchId]))
      .digest('hex');
    // RFC 9562 UUIDv8 layout for deterministic, application-defined identifiers.
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    return { branchId, id };
  });
}

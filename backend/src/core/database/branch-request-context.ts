import { AsyncLocalStorage } from 'node:async_hooks';
import type { BranchContext } from '../../shared/types.js';

const storage = new AsyncLocalStorage<BranchContext>();

export function runWithBranchContext<T>(
  context: BranchContext,
  work: () => T
): T {
  return storage.run(context, work);
}

export function currentBranchContext(): BranchContext | undefined {
  return storage.getStore();
}

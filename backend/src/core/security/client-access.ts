import { AsyncLocalStorage } from 'node:async_hooks';

export type ClientScope = 'none' | 'own' | 'portfolio' | 'branches' | 'institution' | 'legacy';
type ClientActor = { tenantId: string; userId: string; permissions: readonly string[]; assignedPortfolioScope?: boolean };

export function resolveClientScope(permissions: readonly string[], assignedPortfolioScope = false): ClientScope {
  const granted = resolveGrantedClientScope(permissions);
  if (assignedPortfolioScope && granted !== 'none' && granted !== 'own') return 'portfolio';
  return granted;
}

function resolveGrantedClientScope(permissions: readonly string[]): ClientScope {
  const assigned = permissions.includes('portfolio.assigned');
  if ((permissions.includes('*') && !assigned)
      || (permissions.includes('clients.scope.institution') && permissions.includes('branches.view-all'))) {
    return 'institution';
  }
  if (permissions.includes('clients.scope.branches')) return 'branches';
  if (permissions.includes('clients.scope.portfolio')) return 'portfolio';
  if (permissions.includes('clients.scope.own')) return 'own';
  if (permissions.includes('clients.scope.legacy') || permissions.includes('*')) {
    return assigned ? 'portfolio' : 'legacy';
  }
  return 'none';
}

export function canReadClientPersonalData(permissions: readonly string[]): boolean {
  return permissions.includes('*') || permissions.includes('clients.sensitive.view');
}

const clientActor = new AsyncLocalStorage<ClientActor>();

export function runWithClientActor<T>(actor: ClientActor, work: () => T): T {
  return clientActor.run(actor, work);
}

export function currentClientActor(): ClientActor | undefined {
  return clientActor.getStore();
}

export const CLIENT_PERSONAL_FIELDS = [
  'documentType', 'documentNumber', 'issuingCountry', 'phone', 'email', 'address',
  'province', 'municipality', 'sector', 'occupation', 'notes', 'reviewNotes', 'archiveReason'
] as const;

export function clientDirectoryProjection<T extends Record<string, unknown>>(
  row: T, permissions: readonly string[]
): T {
  if (canReadClientPersonalData(permissions)) return row;
  const visible: Record<string, unknown> = { ...row };
  for (const key of CLIENT_PERSONAL_FIELDS) if (key in visible) visible[key] = null;
  return visible as T;
}

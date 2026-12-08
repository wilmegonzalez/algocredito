/** Client scope narrows the UI. The API and RLS authorize each record. */
export function clientScopeIsAssigned(effectivePermissions?: readonly string[] | null): boolean {
  const permissions = effectivePermissions ?? [];
  const institution = permissions.includes('clients.scope.institution')
    && permissions.includes('branches.view-all');
  const broad = institution || permissions.includes('clients.scope.branches') || permissions.includes('*');
  return permissions.includes('portfolio.assigned') || (!broad
    && (permissions.includes('clients.scope.own') || permissions.includes('clients.scope.portfolio')));
}

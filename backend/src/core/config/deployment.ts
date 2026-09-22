export type DeploymentMode = 'CLOUD' | 'ON_PREMISES';
export type TenancyMode = 'MULTI_TENANT' | 'SINGLE_TENANT';

export interface DeploymentPolicy {
  deploymentMode: DeploymentMode;
  tenancyMode: TenancyMode;
  singleTenantId: string | null;
  publicRegistrationEnabled: boolean;
  organizationSelectionEnabled: boolean;
  subscriptionsEnabled: boolean;
}

export function buildDeploymentPolicy(input: {
  deploymentMode: DeploymentMode;
  tenancyMode: TenancyMode;
  singleTenantId?: string;
}): DeploymentPolicy {
  if (
    input.deploymentMode === 'CLOUD'
    && input.tenancyMode !== 'MULTI_TENANT'
  ) {
    throw new Error('DEPLOYMENT_MODE=CLOUD requiere TENANCY_MODE=MULTI_TENANT.');
  }
  if (
    input.deploymentMode === 'ON_PREMISES'
    && input.tenancyMode !== 'SINGLE_TENANT'
  ) {
    throw new Error('DEPLOYMENT_MODE=ON_PREMISES requiere TENANCY_MODE=SINGLE_TENANT.');
  }
  if (input.tenancyMode === 'SINGLE_TENANT' && !input.singleTenantId) {
    throw new Error('SINGLE_TENANT_ID es obligatorio en modo SINGLE_TENANT.');
  }
  if (input.tenancyMode === 'MULTI_TENANT' && input.singleTenantId) {
    throw new Error('SINGLE_TENANT_ID no debe configurarse en modo MULTI_TENANT.');
  }

  const cloud = input.deploymentMode === 'CLOUD';
  return {
    deploymentMode: input.deploymentMode,
    tenancyMode: input.tenancyMode,
    singleTenantId: input.singleTenantId ?? null,
    publicRegistrationEnabled: cloud,
    organizationSelectionEnabled: cloud,
    subscriptionsEnabled: cloud
  };
}

export function assertTenantMatchesDeployment(
  deployment: DeploymentPolicy,
  tenantId: string
): void {
  if (
    deployment.tenancyMode === 'SINGLE_TENANT'
    && tenantId !== deployment.singleTenantId
  ) {
    const error = new Error('La sesión no pertenece a la empresa configurada.');
    Object.assign(error, {
      status: 401,
      code: 'INVALID_DEPLOYMENT_TENANT'
    });
    throw error;
  }
}

import { grantsPermission } from '../../core/security/permissions.js';

/** La ficha ya exige estos permisos para leer expedientes archivados/anonimizados. */
export function canReadArchivedClients(permissions: string[]): boolean {
  return ['clients.archive', 'clients.anonymize', 'clients.purge']
    .some(permission => grantsPermission(permissions, permission));
}

export const CLIENT_DEPENDENCY_LABELS = {
  loans: 'Tiene préstamos o solicitudes de préstamo.',
  payments: 'Tiene pagos registrados.',
  contracts: 'Tiene contratos o documentos de préstamo.',
  identityDocuments: 'Tiene documentos de identidad.',
  collectionActions: 'Tiene gestiones de cobranza.',
  paymentPromises: 'Tiene promesas de pago.',
  paymentAgreements: 'Tiene acuerdos de pago.',
  guarantors: 'Tiene garantes asociados.',
  collateralAssets: 'Tiene bienes o garantías asociados.',
  customerAccounts: 'Tiene cuentas de clientes o solicitudes de apertura.',
  affiliations: 'Tiene afiliaciones registradas.',
  complianceProfiles: 'Tiene perfiles de cumplimiento.'
} as const;

export type ClientDependencyKey = keyof typeof CLIENT_DEPENDENCY_LABELS;
export type ClientDependencies = Record<ClientDependencyKey, number>;

export function evaluateClientLifecycle(input: {
  approvalStatus: string;
  isArchived: boolean;
  isAnonymized: boolean;
  retentionElapsed: boolean;
  retentionUntil: string;
  dependencies: ClientDependencies;
}) {
  const dependencyReasons = (
    Object.entries(input.dependencies) as Array<[ClientDependencyKey, number]>
  )
    .filter(([, count]) => count > 0)
    .map(([key]) => CLIENT_DEPENDENCY_LABELS[key]);
  const destructiveReasons = [
    ...(input.approvalStatus === 'REJECTED'
      ? []
      : ['Solo puede anonimizarse o eliminarse un cliente rechazado.']),
    ...(input.isAnonymized
      ? ['El cliente ya fue anonimizado.']
      : []),
    ...dependencyReasons,
    ...(input.retentionElapsed
      ? []
      : [`La retención vigente finaliza el ${input.retentionUntil}.`])
  ];
  return {
    canArchive: input.approvalStatus === 'REJECTED'
      && !input.isArchived
      && !input.isAnonymized,
    canRestore: input.isArchived && !input.isAnonymized,
    canAnonymize: destructiveReasons.length === 0,
    canPurge: destructiveReasons.length === 0,
    archiveRestriction: input.approvalStatus !== 'REJECTED'
      ? 'Solo pueden archivarse clientes rechazados.'
      : input.isAnonymized
        ? 'Un registro anonimizado no puede restaurarse ni archivarse nuevamente.'
        : input.isArchived
          ? 'El cliente ya está archivado.'
          : null,
    destructiveReasons,
    dependencies: input.dependencies,
    retentionUntil: input.retentionUntil
  };
}

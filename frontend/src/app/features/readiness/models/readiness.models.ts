export type ReadinessSeverity = 'REQUIRED' | 'RECOMMENDED';
export type ReadinessStatus = 'OK' | 'PENDING' | 'NOT_APPLICABLE';

export type ReadinessStage =
  | 'CONFIGURACION_PENDIENTE'
  | 'LISTA_PARA_PRUEBAS'
  | 'LISTA_PARA_PRODUCCION';

export interface ReadinessItem {
  key: string;
  group: string;
  label: string;
  detail: string;
  severity: ReadinessSeverity;
  status: ReadinessStatus;
  /** Ruta del frontend donde se resuelve el pendiente, si aplica. */
  action?: string;
}

export interface ReadinessSummary {
  stage: ReadinessStage;
  total: number;
  ok: number;
  pending: number;
  notApplicable: number;
  pendingRequired: number;
  cashModuleEnabled: boolean;
  emailEnabled: boolean;
  items: ReadinessItem[];
}

export interface SetupReadiness extends ReadinessSummary {
  setupCompletedAt: string | null;
}

export interface InfrastructureReadiness {
  schemaVersion: number;
  expectedSchemaVersion: number;
  rlsForcedTables: number;
  rlsExpectedTables: number;
  httpsEnforced: boolean;
  clamavEnabled: boolean;
  backupConfigured: boolean;
  lastBackupAt: string | null;
  restoreTested: boolean;
}

export interface ProductionReadiness extends ReadinessSummary {
  infrastructure: InfrastructureReadiness;
}

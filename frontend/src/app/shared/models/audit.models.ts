/**
 * Eventos de auditoría tal como los devuelve `GET /audit`.
 *
 * Los consultan Seguridad (el centro de auditoría) y las fichas de otros
 * dominios (el historial de un préstamo): es un contrato neutral.
 */
export type AuditSection = 'INTERNAL' | 'SECURITY' | 'ADMIN' | 'SYSTEM';

export interface AuditLog {
  id: string;
  action: string;
  entityType: string;
  entityId?: string;
  metadata: Record<string, unknown>;
  requestId?: string;
  ipAddress?: string;
  userAgent?: string;
  createdAt: string;
  actorId?: string;
  actorName?: string;
  actorEmail?: string;
  result: 'SUCCESS' | 'DENIED';
  /** Sucursal donde ocurrió, cuando el evento la tiene. */
  branchId?: string | null;
  branchName?: string | null;
  /** Revisión a la que pertenece. La decide el servidor. */
  section?: AuditSection;
  /**
   * Cómo se llama lo que fue tocado: el número del préstamo, el recibo, el
   * nombre del cliente. Se resuelve al leer, así que sigue el nombre actual.
   */
  subject?: { reference?: string | null; holder?: string | null } | null;
}

export interface AuditActor {
  id: string;
  name: string;
  email: string;
}

export interface AuditResponse {
  items: AuditLog[];
  /** Meses que la bitácora conserva y consulta (AUD-08.1). */
  retentionMonths: number;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  summary: {
    total: number;
    last24Hours: number;
    accessEvents: number;
    securityEvents: number;
    internalEvents: number;
    securitySectionEvents: number;
    adminEvents: number;
    systemEvents: number;
  };
  options: {
    actions: string[];
    entityTypes: string[];
    results: Array<'SUCCESS' | 'DENIED'>;
    actors: AuditActor[];
    branches: Array<{ id: string; name: string }>;
  };
  /**
   * Secciones que esta persona puede leer.
   *
   * Vienen del servidor, no se deducen en la pantalla: es el mismo cálculo que
   * recorta la consulta, así que una pestaña visible siempre tiene detrás
   * permiso de verdad.
   */
  sections: AuditSection[];
  actor?: AuditActor | null;
}

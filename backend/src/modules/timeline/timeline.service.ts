import type { Request } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { canReadArchivedClients } from '../customers/client-lifecycle.rules.js';
import {
  assignedPortfolioOnly,
  authOf
} from '../../shared/http/request-helpers.js';
import {
  resolveScope,
  timelineFor,
  timelineRepository as repository
} from './timeline.repository.js';
import {
  timelineParamsSchema,
  timelineQuerySchema
} from './timeline.schemas.js';

/**
 * Historia completa de un cliente o de un préstamo.
 *
 * Reúne lo que ya está registrado en sus propias tablas: pagos, promesas,
 * gestiones, aprobaciones, desembolsos, documentos y cambios de
 * responsable. No hay tabla de timeline y no se duplica nada.
 *
 * El alcance de cartera se aplica al resolver el expediente: quien solo ve
 * lo suyo no puede leer la historia de un préstamo ajeno pidiéndola por
 * identificador.
 */
function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

export async function entityTimeline(req: Request) {
  const auth = authOf(req);
  const params = timelineParamsSchema.parse({
    entityKind: String(req.params.entityKind ?? '').toUpperCase(),
    entityId: req.params.entityId
  });
  const query = timelineQuerySchema.parse(req.query);
  const assignedOnly = assignedPortfolioOnly(req);
  const canViewLoans = hasPermission(auth, 'loans.view');
  if (!hasPermission(auth, params.entityKind === 'CLIENT' ? 'clients.view' : 'loans.view')) {
    throw controlled(403, 'TIMELINE_FORBIDDEN', 'No tienes permiso para consultar este expediente.');
  }

  return repository.withTenant(auth.tenantId, async (client) => {
    const scope = await resolveScope(client, {
      tenantId: auth.tenantId,
      entityKind: params.entityKind,
      entityId: params.entityId,
      assignedOnly,
      userId: auth.userId,
      canReadArchivedClients: canReadArchivedClients(auth.permissions)
    });
    if (!scope) {
      throw controlled(
        404,
        'TIMELINE_NOT_FOUND',
        'No se encontró el expediente o está fuera de tu cartera autorizada.'
      );
    }
    const entries = await timelineFor(client, {
      tenantId: auth.tenantId,
      clientId: scope.clientId,
      loanId: scope.loanId,
      limit: query.limit,
      assignedOnly,
      userId: auth.userId,
      canViewLoans,
      canViewClientDocuments: hasPermission(auth, 'clients.documents.view'),
      canViewCollections: hasPermission(auth, 'collections.view')
    });
    return {
      entityKind: params.entityKind,
      entityId: params.entityId,
      entries,
      /** Se avisa si hay más historia que la traída. */
      truncated: entries.length >= query.limit
    };
  });
}

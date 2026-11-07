import type { RequestHandler } from 'express';
import { AUDIT_RETENTION_MONTHS } from '../../core/database/database.js';
import {
  assignedPortfolioOnly,
  authOf,
  uuid
} from '../../shared/http/request-helpers.js';
import {
  auditRepository as repository,
  findAuditLogs,
  findLoanAuditLogs,
  findTenantUser
} from './audit.repository.js';
import { auditQuerySchema } from './audit.schemas.js';
import { visibleAuditSections } from './audit-sections.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { hasAssignedPortfolioScope } from '../customers/client-workflow.service.js';

async function respondWithAuditLogs(
  req: Parameters<RequestHandler>[0],
  res: Parameters<RequestHandler>[1],
  forcedActorId = ''
) {
  const auth = authOf(req);
  const query = auditQuerySchema.parse(req.query);
  const response = await repository.withTenant(auth.tenantId, async (client) => {
    const actorId = forcedActorId || query.actorId;
    let actor = null;
    if (actorId) {
      actor = await findTenantUser(client, auth.tenantId, actorId);
      if (!actor) return null;
    }
    /*
     * Qué secciones puede leer esta persona. Se decide en el servidor y se
     * aplica a la consulta, no a la pantalla: esconder una pestaña no impide
     * pedir sus eventos, y estos son los registros de acceso y credenciales
     * de toda la empresa.
     */
    const secciones = visibleAuditSections(auth.permissions ?? []);
    const result = await findAuditLogs(
      client,
      auth.tenantId,
      query,
      forcedActorId,
      branchContextOf(req)?.branchId ?? '',
      secciones,
      // AUD-08.3: con alcance de cartera, los eventos de préstamos, clientes y
      // cobros se limitan a su cartera; el resto conserva su sección.
      hasAssignedPortfolioScope(auth.roleCode, auth.permissions ?? []) ? auth.userId : null,
      // C-12: los cierres contables son de toda la empresa. Sin alcance conocido no se muestran.
      branchContextOf(req)?.canViewAll !== true
    );
    return {
      ...result,
      actor,
      retentionMonths: AUDIT_RETENTION_MONTHS
    };
  });
  if (!response) {
    res.status(404).json({
      code: 'TEAM_MEMBER_NOT_FOUND',
      message: 'El usuario no pertenece a esta empresa.'
    });
    return;
  }
  res.json(response);
}

export const getAuditLogs: RequestHandler = async (req, res, next) => {
  try {
    await respondWithAuditLogs(req, res);
  } catch (error) {
    next(error);
  }
};

export const getUserAuditLogs: RequestHandler = async (req, res, next) => {
  try {
    const userId = uuid.parse(req.params.userId);
    await respondWithAuditLogs(req, res, userId);
  } catch (error) {
    next(error);
  }
};

export const getLoanAuditLogs: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const query = auditQuerySchema.parse(req.query);
    const assignedOnly = assignedPortfolioOnly(req);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await client.query(
        `SELECT id
         FROM loans
         WHERE tenant_id = $1
           AND id = $2
           AND ($3::boolean = false OR assigned_to = $4)`,
        [auth.tenantId, loanId, assignedOnly, auth.userId]
      );
      if (!loan.rowCount) return null;
      return {
        ...(await findLoanAuditLogs(client, auth.tenantId, loanId, query)),
        retentionMonths: AUDIT_RETENTION_MONTHS
      };
    });
    if (!response) {
      res.status(404).json({ message: 'Préstamo no encontrado.' });
      return;
    }
    res.json(response);
  } catch (error) {
    next(error);
  }
};

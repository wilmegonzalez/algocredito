import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { audit } from '../../shared/utils.js';
import { renderDetailedReport } from '../reports/report-export.service.js';
import { DETAILED_REPORT_FORMATS } from '../reports/report-catalog.js';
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
    const result = await readVisibleLogs(client, req, query, forcedActorId);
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
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(response);
}

function readVisibleLogs(client: PoolClient, req: Request, query: z.infer<typeof auditQuerySchema>, forcedActorId = '') {
  const auth = authOf(req);
  const branch = branchContextOf(req);
  return findAuditLogs(
    client, auth.tenantId, query, forcedActorId, branch?.branchId ?? '',
    visibleAuditSections(auth.permissions ?? []),
    hasAssignedPortfolioScope(auth.permissions ?? [], auth.assignedPortfolioScope) ? auth.userId : null,
    branch?.canViewAll !== true
  );
}

export const exportAuditLogs: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const { format: rawFormat, ...filters } = req.query;
    const format = z.enum(DETAILED_REPORT_FORMATS).parse(rawFormat);
    const query = auditQuerySchema.parse(filters);
    const limit = 5_000;
    const file = await repository.withTenant(auth.tenantId, async client => {
      const result = await readVisibleLogs(client, req, { ...query, page: 1, limit });
      if (result.pagination.total > limit || result.pagination.total !== result.items.length) {
        throw { status: 422, code: 'REPORT_EXPORT_LIMIT', message: 'Acota los filtros para exportar el conjunto completo de eventos.' };
      }
      const org = (await client.query<{ name: string; timezone: string; day: string }>(
        `SELECT name, timezone, (statement_timestamp() AT TIME ZONE timezone)::date::text AS day
         FROM organizations WHERE id = $1`, [auth.tenantId])).rows[0]!;
      const rows = result.items.map(item => ({
        id: item.id, timestamp: new Date(item.createdAt).toISOString(), section: item.section,
        action: item.action, result: item.result, entityType: item.entityType, actor: item.actorId,
        branch: item.branchName
      }));
      const exported = await renderDetailedReport({
        definition: {
          title: 'Bitácora interna de auditoría',
          description: 'Eventos autorizados. Fechas UTC. Referencias de auditoría sin el contenido de la operación.',
          supportsDateRange: true,
          columns: [
            { key: 'id', label: 'Evento', type: 'text' },
            { key: 'timestamp', label: 'Fecha UTC', type: 'text' },
            { key: 'section', label: 'Sección', type: 'text' },
            { key: 'action', label: 'Acción', type: 'text' },
            { key: 'result', label: 'Resultado', type: 'text' },
            { key: 'entityType', label: 'Módulo', type: 'text' },
            { key: 'actor', label: 'Actor', type: 'text' },
            { key: 'branch', label: 'Sucursal', type: 'text' }
          ]
        },
        organization: { ...org, currency: '' },
        period: { from: query.from || 'Inicio de conservación', to: query.to || 'Consulta actual', operationalDate: org.day },
        filters: { Sección: query.section, Acción: query.action, Módulo: query.entityType,
          Grupo: query.group, Resultado: query.result, Sucursal: query.branchId },
        summary: [{ label: 'Eventos', value: rows.length, type: 'integer' }],
        rows
      }, format);
      await audit(client, auth.tenantId, auth.userId, 'REPORT_EXPORTED', 'organization', auth.tenantId,
        { reportCode: 'AUDIT_ACTIVITY', format: format.toUpperCase(), rowCount: rows.length });
      return exported;
    });
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Type': file.mime,
      'Content-Disposition': `attachment; filename="auditoria-interna.${format}"`,
      'X-Content-Type-Options': 'nosniff'
    }).send(file.buffer);
  } catch (error) {
    next(error);
  }
};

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

import bcrypt from 'bcryptjs';
import { assertClientInScope } from './client-scope.js';
import type { RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { currentRequestContext } from '../../core/http/request-context.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { customersRepository as repository } from './customers.repository.js';
import {
  clientArchiveSchema,
  clientDestructiveActionSchema
} from './customers.schemas.js';
import {
  evaluateClientLifecycle,
  type ClientDependencies
} from './client-lifecycle.rules.js';

type LifecycleRow = {
  id: string;
  approvalStatus: string;
  isArchived: boolean;
  isAnonymized: boolean;
  archivedAt: string | null;
  archiveReason: string | null;
  retentionUntil: string;
  retentionElapsed: boolean;
  loans: number;
  payments: number;
  contracts: number;
  identityDocuments: number;
  collectionActions: number;
  paymentPromises: number;
  paymentAgreements: number;
  guarantors: number;
  collateralAssets: number;
  customerAccounts: number;
  affiliations: number;
  complianceProfiles: number;
};

const dependencyKeys = [
  'loans',
  'payments',
  'contracts',
  'identityDocuments',
  'collectionActions',
  'paymentPromises',
  'paymentAgreements',
  'guarantors',
  'collateralAssets',
  'customerAccounts',
  'affiliations',
  'complianceProfiles'
] as const;

async function loadLifecycle(
  client: PoolClient,
  tenantId: string,
  clientId: string,
  lock = false
): Promise<LifecycleRow | null> {
  const result = await client.query<LifecycleRow>(
    `SELECT customer.id,
            customer.approval_status::text AS "approvalStatus",
            customer.is_archived AS "isArchived",
            customer.is_anonymized AS "isAnonymized",
            customer.archived_at AS "archivedAt",
            customer.archive_reason AS "archiveReason",
            (
              COALESCE(customer.reviewed_at, customer.created_at)
              + make_interval(days => organization.rejected_client_retention_days)
            )::date::text AS "retentionUntil",
            CURRENT_TIMESTAMP >= (
              COALESCE(customer.reviewed_at, customer.created_at)
              + make_interval(days => organization.rejected_client_retention_days)
            ) AS "retentionElapsed",
            (SELECT COUNT(*)::int FROM loans item
              WHERE item.tenant_id=$1 AND item.client_id=$2) AS loans,
            (SELECT COUNT(*)::int FROM payments item
              JOIN loans loan ON loan.tenant_id=item.tenant_id
                AND loan.id=item.loan_id
              WHERE item.tenant_id=$1 AND loan.client_id=$2) AS payments,
            (SELECT COUNT(*)::int FROM loan_contracts item
              JOIN loans loan ON loan.tenant_id=item.tenant_id
                AND loan.id=item.loan_id
              WHERE item.tenant_id=$1 AND loan.client_id=$2) AS contracts,
            (SELECT COUNT(*)::int FROM client_identity_documents item
              WHERE item.tenant_id=$1 AND item.client_id=$2)
              AS "identityDocuments",
            (SELECT COUNT(*)::int FROM collection_actions item
              WHERE item.tenant_id=$1 AND item.client_id=$2)
              AS "collectionActions",
            (SELECT COUNT(*)::int FROM payment_promises item
              WHERE item.tenant_id=$1 AND item.client_id=$2)
              AS "paymentPromises",
            (SELECT COUNT(*)::int FROM payment_agreements item
              WHERE item.tenant_id=$1 AND item.client_id=$2)
              AS "paymentAgreements",
            (SELECT COUNT(*)::int FROM guarantors item
              WHERE item.tenant_id=$1 AND item.client_id=$2) AS guarantors,
            (SELECT COUNT(*)::int FROM collateral_assets item
              WHERE item.tenant_id=$1 AND item.client_id=$2)
              AS "collateralAssets",
            -- 160: cuentas (en cualquier estado), afiliaciones y perfiles de
            -- cumplimiento se conservan; impiden anonimizar o eliminar.
            (SELECT COUNT(*)::int FROM customer_account_parties item
              WHERE item.tenant_id=$1 AND item.client_id=$2)
              AS "customerAccounts",
            (SELECT COUNT(*)::int FROM party_affiliations item
              WHERE item.tenant_id=$1 AND item.client_id=$2)
              AS affiliations,
            (SELECT COUNT(*)::int FROM client_compliance_profiles item
              WHERE item.tenant_id=$1 AND item.client_id=$2)
              AS "complianceProfiles"
     FROM clients customer
     JOIN organizations organization ON organization.id=customer.tenant_id
     WHERE customer.tenant_id=$1 AND customer.id=$2
     ${lock ? 'FOR UPDATE OF customer' : ''}`,
    [tenantId, clientId]
  );
  return result.rows[0] ?? null;
}

function responseFor(row: LifecycleRow) {
  const dependencies = Object.fromEntries(
    dependencyKeys.map((key) => [key, Number(row[key])])
  ) as ClientDependencies;
  return {
    clientId: row.id,
    approvalStatus: row.approvalStatus,
    isArchived: row.isArchived,
    isAnonymized: row.isAnonymized,
    archivedAt: row.archivedAt,
    archiveReason: row.archiveReason,
    ...evaluateClientLifecycle({
      approvalStatus: row.approvalStatus,
      isArchived: row.isArchived,
      isAnonymized: row.isAnonymized,
      retentionElapsed: row.retentionElapsed,
      retentionUntil: row.retentionUntil,
      dependencies
    })
  };
}

async function confirmCurrentPassword(
  client: PoolClient,
  userId: string,
  currentPassword: string
): Promise<boolean> {
  const result = await client.query(
    `SELECT password_hash AS "passwordHash"
     FROM users WHERE id=$1 AND is_active=true`,
    [userId]
  );
  return Boolean(
    result.rowCount
    && await bcrypt.compare(currentPassword, result.rows[0].passwordHash)
  );
}

async function recordTombstone(
  client: PoolClient,
  input: {
    tenantId: string;
    clientId: string;
    operation: 'ANONYMIZED' | 'PURGED';
    actorId: string;
    reason: string;
  }
): Promise<void> {
  const context = currentRequestContext();
  await client.query(
    `INSERT INTO client_lifecycle_tombstones (
       tenant_id, client_id, operation, performed_by, reason,
       request_id, ip_address, user_agent
     )
     VALUES ($1,$2,$3,$4,$5,$6,NULLIF($7,'')::inet,$8)`,
    [
      input.tenantId,
      input.clientId,
      input.operation,
      input.actorId,
      input.reason,
      context?.requestId ?? null,
      context?.ipAddress?.replace(/^::ffff:/, '') ?? null,
      context?.userAgent?.slice(0, 500) ?? null
    ]
  );
}

export const getClientLifecycle: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.id);
    const row = await repository.withTenant(
      auth.tenantId,
      async (client) => {
        await assertClientInScope(client, req, clientId);
        return loadLifecycle(client, auth.tenantId, clientId);
      }
    );
    if (!row) {
      res.status(404).json({ message: 'Cliente no encontrado.' });
      return;
    }
    res.json(responseFor(row));
  } catch (error) {
    next(error);
  }
};

export const postClientArchive: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.id);
    const { reason } = clientArchiveSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      await assertClientInScope(client, req, clientId);
      const row = await loadLifecycle(client, auth.tenantId, clientId, true);
      if (!row) return { error: 'NOT_FOUND' } as const;
      const eligibility = responseFor(row);
      if (!eligibility.canArchive) {
        return {
          error: 'NOT_ELIGIBLE',
          message: eligibility.archiveRestriction
        } as const;
      }
      await client.query(
        `UPDATE clients
         SET is_archived=true, archived_at=CURRENT_TIMESTAMP,
             archived_by=$3, archive_reason=$4, status='INACTIVE'
         WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, clientId, auth.userId, reason]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'CLIENT_ARCHIVED',
        'client',
        clientId,
        { reason, previousStatus: row.approvalStatus }
      );
      return { archived: true, isArchived: true };
    });
    if ('error' in result) {
      res.status(result.error === 'NOT_FOUND' ? 404 : 409).json({
        message: result.error === 'NOT_FOUND'
          ? 'Cliente no encontrado.'
          : result.message
      });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const postClientRestore: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.id);
    const { reason } = clientArchiveSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      await assertClientInScope(client, req, clientId);
      const row = await loadLifecycle(client, auth.tenantId, clientId, true);
      if (!row) return { error: 'NOT_FOUND' } as const;
      const eligibility = responseFor(row);
      if (!eligibility.canRestore) {
        return {
          error: 'NOT_ELIGIBLE',
          message: row.isAnonymized
            ? 'Un cliente anonimizado no puede restaurarse.'
            : 'El cliente no está archivado.'
        } as const;
      }
      await client.query(
        `UPDATE clients
         SET is_archived=false, archived_at=NULL, archived_by=NULL,
             archive_reason=NULL, status='INACTIVE'
         WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, clientId]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'CLIENT_RESTORED',
        'client',
        clientId,
        { reason, approvalStatus: row.approvalStatus }
      );
      return { restored: true, isArchived: false };
    });
    if ('error' in result) {
      res.status(result.error === 'NOT_FOUND' ? 404 : 409).json({
        message: result.error === 'NOT_FOUND'
          ? 'Cliente no encontrado.'
          : result.message
      });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

async function destructiveAction(
  req: Parameters<RequestHandler>[0],
  operation: 'ANONYMIZED' | 'PURGED'
) {
  const auth = authOf(req);
  const clientId = uuid.parse(req.params.id);
  const data = clientDestructiveActionSchema.parse(req.body);
  const expectedConfirmation = operation === 'ANONYMIZED'
    ? 'ANONIMIZAR'
    : 'ELIMINAR DEFINITIVAMENTE';
  if (data.confirmation !== expectedConfirmation) {
    return {
      status: 400,
      body: {
        message: `Escribe exactamente “${expectedConfirmation}” para continuar.`
      }
    };
  }
  const result = await repository.withTenant(auth.tenantId, async (client) => {
    await assertClientInScope(client, req, clientId);
      const row = await loadLifecycle(client, auth.tenantId, clientId, true);
    if (!row) return { error: 'NOT_FOUND' } as const;
    const eligibility = responseFor(row);
    if (!eligibility.canAnonymize || !eligibility.canPurge) {
      return {
        error: 'NOT_ELIGIBLE',
        reasons: eligibility.destructiveReasons
      } as const;
    }
    if (!await confirmCurrentPassword(client, auth.userId, data.currentPassword)) {
      return { error: 'REAUTHENTICATION_FAILED' } as const;
    }
    await client.query(
      `DELETE FROM client_approval_events
       WHERE tenant_id=$1 AND client_id=$2`,
      [auth.tenantId, clientId]
    );
    await recordTombstone(client, {
      tenantId: auth.tenantId,
      clientId,
      operation,
      actorId: auth.userId,
      reason: data.reason
    });
    // 147: el rol de la aplicación no borra la bitácora. La función del dueño
    // del esquema solo borra la auditoría del cliente cuando ya existe su
    // lápida, registrada justo arriba en esta misma transacción.
    await client.query('SELECT audit_erase_client_147($1)', [clientId]);
    // El historial de correos conserva que hubo un envío, no a quién.
    await client.query(
      `UPDATE client_communications SET recipient_masked=NULL WHERE tenant_id=$1 AND client_id=$2`,
      [auth.tenantId, clientId]
    );
    if (operation === 'ANONYMIZED') {
      await client.query(
        `UPDATE clients SET
           document_number=NULL, issuing_country=NULL,
           first_name='Cliente',
           last_name='anonimizado-' || left(id::text, 8),
           phone='[ANONIMIZADO]', email=NULL, address=NULL,
           occupation=NULL, notes=NULL,
           -- normalized_email y normalized_document_number son columnas
           -- generadas a partir de email y document_number: al vaciar
           -- esos dos se vacían solas. Asignarlas aquí aborta la
           -- anonimización entera con SQLSTATE 428C9.
           status='INACTIVE', approval_status='REJECTED',
           reviewed_by=NULL, reviewed_at=NULL, review_notes=NULL,
           assigned_to=NULL, is_archived=true,
           archived_at=CURRENT_TIMESTAMP, archived_by=$3,
           archive_reason=$4, is_anonymized=true,
           anonymized_at=CURRENT_TIMESTAMP, anonymized_by=$3
         WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, clientId, auth.userId, data.reason]
      );
    } else {
      await client.query(
        `DELETE FROM clients WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, clientId]
      );
    }
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      operation === 'ANONYMIZED' ? 'CLIENT_ANONYMIZED' : 'CLIENT_PURGED',
      'client',
      clientId,
      {
        operation,
        reason: data.reason,
        personalDataRetained: false
      }
    );
    return {
      operation,
      clientId,
      irreversible: true
    };
  });
  if ('error' in result) {
    if (result.error === 'NOT_FOUND') {
      return { status: 404, body: { message: 'Cliente no encontrado.' } };
    }
    if (result.error === 'REAUTHENTICATION_FAILED') {
      return {
        status: 401,
        body: { message: 'No pudimos confirmar tu identidad.' }
      };
    }
    return {
      status: 409,
      body: {
        message: 'El cliente no es elegible para esta operación.',
        reasons: result.reasons
      }
    };
  }
  return { status: 200, body: result };
}

export const postClientAnonymize: RequestHandler = async (req, res, next) => {
  try {
    const result = await destructiveAction(req, 'ANONYMIZED');
    res.status(result.status).json(result.body);
  } catch (error) {
    next(error);
  }
};

export const postClientPurge: RequestHandler = async (req, res, next) => {
  try {
    const result = await destructiveAction(req, 'PURGED');
    res.status(result.status).json(result.body);
  } catch (error) {
    const databaseError = error as { code?: string };
    if (databaseError.code === '23503') {
      res.status(409).json({
        message: 'El cliente adquirió una relación y ya no puede eliminarse.'
      });
      return;
    }
    next(error);
  }
};

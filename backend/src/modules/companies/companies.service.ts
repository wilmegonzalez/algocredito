import {hasPermission} from '../../core/security/auth.middleware.js';
import {financialOperatorOverview} from '../../core/policies/financial-operator.js';
import type { RequestHandler } from 'express';
import { isValidDominicanCedula, isValidDominicanRnc } from '../../shared/dominican.js';
import {
  authOf
} from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import {
  recordTenantPolicyVersion
} from '../../core/policies/tenant-policy.service.js';
import { companiesRepository as repository } from './companies.repository.js';
import { companySettingsSchema } from './companies.schemas.js';
import { config } from '../../core/config/environment.js';
import { enqueueJob } from '../operations/operations.repository.js';
import { provisioningJobKey } from '../subscriptions/algoback/algoback-provisioning.service.js';

export const getOrganizationSettings: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const settings = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, name, legal_name AS "legalName",
                  entity_type AS "entityType",
                  tax_id_type AS "taxIdType", tax_id AS "taxId",
                  identity_declared_at AS "identityDeclaredAt",
                  -- La identidad legal no se edita como un campo más una vez
                  -- provisionada en AlgoBack o con suscripción contratada.
                  (
                    identity_declared_at IS NOT NULL AND (
                      EXISTS (SELECT 1 FROM algoback_tenant_links link
                               WHERE link.tenant_id = organizations.id AND link.algoback_tenant_id IS NOT NULL)
                      OR EXISTS (SELECT 1 FROM subscriptions s
                                  WHERE s.tenant_id = organizations.id AND s.status <> 'TRIALING')
                      OR EXISTS (SELECT 1 FROM algoback_subscription_links l
                                  WHERE l.tenant_id = organizations.id AND l.algoback_subscription_id IS NOT NULL)
                    )
                  ) AS "identityLocked",
                  contact_email AS "contactEmail",
                  contact_phone AS "contactPhone", address,
                  province, municipality, sector,
                  logo_url AS "logoUrl",
                  receipt_footer AS "receiptFooter",
                  receipt_paper_size AS "receiptPaperSize",
                  contract_footer AS "contractFooter",
                  cash_module_enabled AS "cashModuleEnabled",
                  email_enabled AS "emailEnabled",
                  setup_completed_at AS "setupCompletedAt",
                  currency, timezone,
                  require_client_document AS "requireClientDocument",
                  require_client_email AS "requireClientEmail",
                  require_client_address AS "requireClientAddress",
                  require_client_approval AS "requireClientApproval",
                  owner_auto_approve_clients AS "ownerAutoApproveClients",
                  rejected_client_retention_days AS "rejectedClientRetentionDays",
                  minimum_loan_amount::float AS "minimumLoanAmount",
                  maximum_loan_amount::float AS "maximumLoanAmount",
                  default_interest_rate::float AS "defaultInterestRate",
                  default_payment_frequency AS "defaultPaymentFrequency",
                  allow_principal_prepayments AS "allowPrincipalPrepayments",
                  require_loan_approval AS "requireLoanApproval",
                  owner_auto_approve_loans AS "ownerAutoApproveLoans",
                  minimum_loan_approvals AS "minimumLoanApprovals",
                  double_approval_above::float AS "doubleApprovalAbove",
                  require_owner_approval_above::float
                    AS "requireOwnerApprovalAbove",
                  require_identity_document_for_disbursement
                    AS "requireIdentityDocumentForDisbursement",
                  require_signed_contract_for_disbursement
                    AS "requireSignedContractForDisbursement",
                  require_signed_contract_copy_for_disbursement
                    AS "requireSignedContractCopyForDisbursement",
                  max_session_duration_minutes AS "maxSessionDurationMinutes",
                  password_min_length AS "passwordMinimumLength",
                  password_require_lowercase AS "passwordRequireLowercase",
                  password_require_uppercase AS "passwordRequireUppercase",
                  password_require_number AS "passwordRequireNumber",
                  password_require_special AS "passwordRequireSpecial",
                  access_schedule_enabled AS "accessScheduleEnabled",
                  to_char(access_start_time, 'HH24:MI') AS "accessStartTime",
                  to_char(access_end_time, 'HH24:MI') AS "accessEndTime",
                  access_days AS "accessDays",
                  require_mfa_for_all_users AS "requireMfaForAllUsers",
                  (
                    SELECT version
                    FROM tenant_policy_versions policy
                    WHERE policy.tenant_id = organizations.id
                      AND policy.is_current = true
                  ) AS "policyVersion",
                  updated_at AS "updatedAt"
           FROM organizations WHERE id = $1`,
        [auth.tenantId]
      );
      return result.rows[0] ? {...result.rows[0],financialOperator:await financialOperatorOverview(client,auth.tenantId,hasPermission(auth,'audit.view')||Boolean((await client.query('SELECT account_declaration_owner_174($1,$2) AS owner',[auth.tenantId,auth.userId])).rows[0]?.owner))} : null;
    });
    if (!settings) {
      res.status(404).json({ message: 'Empresa no encontrada.' });
      return;
    }
    res.json(settings);
  } catch (error) {
    next(error);
  }
};

export const patchOrganizationSettings: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = companySettingsSchema.parse(req.body);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const previous = await client.query(
        `SELECT currency,entity_type AS "entityType",tax_id_type AS "taxIdType",
                  tax_id AS "taxId",
                  identity_declared_at AS "identityDeclaredAt",
                  (
                    identity_declared_at IS NOT NULL AND (
                      EXISTS (SELECT 1 FROM algoback_tenant_links link
                               WHERE link.tenant_id = organizations.id AND link.algoback_tenant_id IS NOT NULL)
                      OR EXISTS (SELECT 1 FROM subscriptions s
                                  WHERE s.tenant_id = organizations.id AND s.status <> 'TRIALING')
                      OR EXISTS (SELECT 1 FROM algoback_subscription_links l
                                  WHERE l.tenant_id = organizations.id AND l.algoback_subscription_id IS NOT NULL)
                    )
                  ) AS "identityLocked",
                  timezone,
                  require_identity_document_for_disbursement
                    AS "requireIdentityDocumentForDisbursement",
                  require_signed_contract_for_disbursement
                    AS "requireSignedContractForDisbursement",
                  require_signed_contract_copy_for_disbursement
                    AS "requireSignedContractCopyForDisbursement",
                  require_client_approval AS "requireClientApproval",
                  owner_auto_approve_clients AS "ownerAutoApproveClients",
                  rejected_client_retention_days AS "rejectedClientRetentionDays",
                  require_loan_approval AS "requireLoanApproval",
                  owner_auto_approve_loans AS "ownerAutoApproveLoans",
                  minimum_loan_approvals AS "minimumLoanApprovals",
                  double_approval_above::float AS "doubleApprovalAbove",
                  require_owner_approval_above::float
                    AS "requireOwnerApprovalAbove",
                  max_session_duration_minutes AS "maxSessionDurationMinutes",
                  password_min_length AS "passwordMinimumLength",
                  password_require_lowercase AS "passwordRequireLowercase",
                  password_require_uppercase AS "passwordRequireUppercase",
                  password_require_number AS "passwordRequireNumber",
                  password_require_special AS "passwordRequireSpecial",
                  access_schedule_enabled AS "accessScheduleEnabled",
                  to_char(access_start_time, 'HH24:MI') AS "accessStartTime",
                  to_char(access_end_time, 'HH24:MI') AS "accessEndTime",
                  access_days AS "accessDays",
                  cash_module_enabled AS "cashModuleEnabled",
                  email_enabled AS "emailEnabled"
           FROM organizations WHERE id = $1 FOR UPDATE`,
        [auth.tenantId]
      );
      const previousPolicy = previous.rows[0];
      if (!previousPolicy) return null;
      /*
       * Identidad legal del titular (133).
       *
       * Declarada al registrarse, sigue la invariante PERSON→CEDULA /
       * COMPANY→RNC con número normalizado, y una vez provisionada o con
       * suscripción contratada no se cambia desde el perfil: es un cambio de
       * identidad legal y va por un flujo controlado (pendiente). Los tenants
       * anteriores sin declaración conservan la edición de siempre; si
       * completan una identidad coherente, queda declarada desde ese momento.
       */
      const identity = resolveIdentityUpdate(previousPolicy, data);
      if ('error' in identity) return identity;
      data.entityType = identity.entityType as 'PERSON' | 'COMPANY';
      data.taxIdType = identity.taxIdType as 'RNC' | 'CEDULA' | '';
      data.taxId = identity.taxId;
      const passwordPolicy = {
        minimumLength: data.passwordMinimumLength
          ?? previousPolicy.passwordMinimumLength,
        requireLowercase: data.passwordRequireLowercase
          ?? previousPolicy.passwordRequireLowercase,
        requireUppercase: data.passwordRequireUppercase
          ?? previousPolicy.passwordRequireUppercase,
        requireNumber: data.passwordRequireNumber
          ?? previousPolicy.passwordRequireNumber,
        requireSpecial: data.passwordRequireSpecial
          ?? previousPolicy.passwordRequireSpecial
      };
      const disablingCashModule = previousPolicy?.cashModuleEnabled === true
        && data.cashModuleEnabled === false;
      if (disablingCashModule) {
        const pendingCash = await client.query(
          `SELECT
             EXISTS (
               SELECT 1 FROM cash_sessions
               WHERE tenant_id = $1
                 AND status NOT IN ('CLOSED', 'CANCELLED')
             ) AS "sessions",
             EXISTS (
               SELECT 1 FROM cash_officer_custodies
               WHERE tenant_id = $1
                 AND status NOT IN ('CLOSED', 'CANCELLED')
             ) AS "custodies",
             EXISTS (
               SELECT 1 FROM cash_transfers
               WHERE tenant_id = $1
                 AND status NOT IN ('RECONCILED', 'CANCELLED', 'REVERSED')
             ) AS "transfers",
             EXISTS (
               SELECT 1 FROM cash_reconciliation_differences
               WHERE tenant_id = $1
                 AND status NOT IN ('CLOSED', 'RESOLVED', 'APPROVED_EXCEPTION')
             ) AS "differences",
             EXISTS (
               SELECT 1 FROM cash_audits
               WHERE tenant_id = $1 AND status IN ('OPEN', 'DECLARED')
             ) AS "audits",
             EXISTS (
               SELECT 1
               FROM cash_vault_movements
               WHERE tenant_id = $1 AND status = 'POSTED'
               GROUP BY vault_id, currency
               HAVING SUM(CASE WHEN direction = 'INFLOW' THEN amount ELSE -amount END) <> 0
             ) AS "vaultBalance"`,
          [auth.tenantId]
        );
        if (Object.values(pendingCash.rows[0] ?? {}).some(Boolean)) {
          return { error: 'CASH_MODULE_HAS_OPEN_OPERATIONS' } as const;
        }
      }
      const accessScheduleChanged = Boolean(
        previousPolicy
        && (
          previousPolicy.accessScheduleEnabled !== data.accessScheduleEnabled
          || previousPolicy.accessStartTime !== data.accessStartTime
          || previousPolicy.accessEndTime !== data.accessEndTime
          || JSON.stringify(previousPolicy.accessDays) !== JSON.stringify(data.accessDays)
        )
      );
      if (auth.role !== 'OWNER' && accessScheduleChanged) {
        const administratorsUsingDefault = await client.query(
          `SELECT 1
             FROM memberships membership
             JOIN roles role
               ON role.id = membership.role_id
              AND role.tenant_id = membership.tenant_id
             WHERE membership.tenant_id = $1
               AND membership.is_active = true
               AND membership.access_schedule_id IS NULL
               AND role.code = 'ADMIN'
             LIMIT 1`,
          [auth.tenantId]
        );
        if (administratorsUsingDefault.rowCount) {
          return { error: 'OWNER_REQUIRED_FOR_ADMIN_SCHEDULE' } as const;
        }
      }
      await client.query(
        `UPDATE memberships
           SET preferred_session_duration_minutes = LEAST(
             preferred_session_duration_minutes,
             $2
           )
           WHERE tenant_id = $1`,
        [auth.tenantId, data.maxSessionDurationMinutes]
      );
      const result = await client.query(
        `UPDATE organizations SET
             name = $2,
             legal_name = NULLIF($3, ''),
             tax_id = NULLIF($4, ''),
             contact_email = NULLIF($5, ''),
             contact_phone = NULLIF($6, ''),
             address = NULLIF($7, ''),
             currency = $8,
             timezone = $9,
             require_client_document = $10,
             require_client_email = $11,
             require_client_address = $12,
             minimum_loan_amount = $13,
             maximum_loan_amount = $14,
             default_interest_rate = $15,
             default_payment_frequency = $16::payment_frequency,
             allow_principal_prepayments = $17,
             require_identity_document_for_disbursement = $18,
             require_signed_contract_for_disbursement = $19,
             require_signed_contract_copy_for_disbursement = $20,
             max_session_duration_minutes = $21,
             access_schedule_enabled = $22,
             access_start_time = $23::time,
             access_end_time = $24::time,
             access_days = $25::smallint[],
             require_client_approval = $26,
             owner_auto_approve_clients = $27,
             require_loan_approval = $28,
             owner_auto_approve_loans = $29,
             minimum_loan_approvals = $30,
             double_approval_above = $31::numeric,
             require_owner_approval_above = $32::numeric,
             rejected_client_retention_days = $33,
             tax_id_type = NULLIF($34, ''),
             province = NULLIF($35, ''),
             municipality = NULLIF($36, ''),
             sector = NULLIF($37, ''),
             logo_url = NULLIF($38, ''),
             receipt_footer = NULLIF($39, ''),
             contract_footer = NULLIF($40, ''),
             cash_module_enabled = $41,
             email_enabled = $42,
             receipt_paper_size = COALESCE(NULLIF($43, ''), receipt_paper_size),
             -- Vacío conserva lo que ya había: un formulario antiguo que no
             -- envíe el tipo de entidad no debe reiniciarlo.
             entity_type = COALESCE(NULLIF($44, ''), entity_type),
             password_min_length = $45,
             password_require_lowercase = $46,
             password_require_uppercase = $47,
             password_require_number = $48,
             password_require_special = $49,
             identity_declared_at = CASE WHEN $50::boolean THEN COALESCE(identity_declared_at, now()) ELSE identity_declared_at END
           WHERE id = $1
           RETURNING id, name, legal_name AS "legalName",
                     identity_declared_at AS "identityDeclaredAt",
                     entity_type AS "entityType",
                     tax_id_type AS "taxIdType", tax_id AS "taxId",
                     contact_email AS "contactEmail",
                     contact_phone AS "contactPhone", address,
                     province, municipality, sector,
                     logo_url AS "logoUrl",
                     receipt_footer AS "receiptFooter",
                  receipt_paper_size AS "receiptPaperSize",
                     contract_footer AS "contractFooter",
                     cash_module_enabled AS "cashModuleEnabled",
                     email_enabled AS "emailEnabled",
                     setup_completed_at AS "setupCompletedAt",
                     currency, timezone,
                     require_client_document AS "requireClientDocument",
                     require_client_email AS "requireClientEmail",
                     require_client_address AS "requireClientAddress",
                     require_client_approval AS "requireClientApproval",
                     owner_auto_approve_clients AS "ownerAutoApproveClients",
                     rejected_client_retention_days AS "rejectedClientRetentionDays",
                     minimum_loan_amount::float AS "minimumLoanAmount",
                     maximum_loan_amount::float AS "maximumLoanAmount",
                     default_interest_rate::float AS "defaultInterestRate",
                     default_payment_frequency AS "defaultPaymentFrequency",
                     allow_principal_prepayments AS "allowPrincipalPrepayments",
                     require_loan_approval AS "requireLoanApproval",
                     owner_auto_approve_loans AS "ownerAutoApproveLoans",
                     minimum_loan_approvals AS "minimumLoanApprovals",
                     double_approval_above::float AS "doubleApprovalAbove",
                     require_owner_approval_above::float
                       AS "requireOwnerApprovalAbove",
                     require_identity_document_for_disbursement
                       AS "requireIdentityDocumentForDisbursement",
                     require_signed_contract_for_disbursement
                       AS "requireSignedContractForDisbursement",
                     require_signed_contract_copy_for_disbursement
                       AS "requireSignedContractCopyForDisbursement",
                     max_session_duration_minutes AS "maxSessionDurationMinutes",
                     password_min_length AS "passwordMinimumLength",
                     password_require_lowercase AS "passwordRequireLowercase",
                     password_require_uppercase AS "passwordRequireUppercase",
                     password_require_number AS "passwordRequireNumber",
                     password_require_special AS "passwordRequireSpecial",
                     access_schedule_enabled AS "accessScheduleEnabled",
                     to_char(access_start_time, 'HH24:MI') AS "accessStartTime",
                     to_char(access_end_time, 'HH24:MI') AS "accessEndTime",
                     access_days AS "accessDays",
                     require_mfa_for_all_users AS "requireMfaForAllUsers",
                     updated_at AS "updatedAt"`,
        [
          auth.tenantId, data.name, data.legalName, data.taxId,
          data.contactEmail, data.contactPhone, data.address, data.currency,
          data.timezone, data.requireClientDocument, data.requireClientEmail,
          data.requireClientAddress, data.minimumLoanAmount,
          data.maximumLoanAmount, data.defaultInterestRate,
          data.defaultPaymentFrequency, data.allowPrincipalPrepayments,
          data.requireIdentityDocumentForDisbursement,
          data.requireSignedContractForDisbursement,
          data.requireSignedContractCopyForDisbursement,
          data.maxSessionDurationMinutes, data.accessScheduleEnabled,
          data.accessStartTime, data.accessEndTime, data.accessDays,
          data.requireClientApproval, data.ownerAutoApproveClients,
          data.requireLoanApproval, data.ownerAutoApproveLoans,
          data.minimumLoanApprovals, data.doubleApprovalAbove,
          data.requireOwnerApprovalAbove, data.rejectedClientRetentionDays,
          data.taxIdType ?? '', data.province ?? '', data.municipality ?? '',
          data.sector ?? '', data.logoUrl ?? '', data.receiptFooter ?? '',
          data.contractFooter ?? '',
          data.cashModuleEnabled ?? previousPolicy.cashModuleEnabled ?? false,
          data.emailEnabled ?? previousPolicy.emailEnabled ?? false,
          // Vacío conserva el valor actual: el tamaño de papel es una
          // preferencia de impresión y no debe reiniciarse porque un
          // formulario antiguo no la envíe.
          data.receiptPaperSize ?? '',
          data.entityType ?? '',
          passwordPolicy.minimumLength,
          passwordPolicy.requireLowercase,
          passwordPolicy.requireUppercase,
          passwordPolicy.requireNumber,
          passwordPolicy.requireSpecial,
          identity.declare
        ]
      );
      if (!result.rowCount) return null;
      const synchronizedDefaultSchedule = await client.query(
        `UPDATE access_schedules schedule
           SET restrictions_enabled = $2,
               access_start_time = $3::time,
               access_end_time = $4::time,
               access_days = $5::smallint[]
           FROM organizations organization
           WHERE organization.id = $1
             AND schedule.tenant_id = organization.id
             AND schedule.id = organization.default_access_schedule_id
           RETURNING schedule.id`,
        [
          auth.tenantId,
          data.accessScheduleEnabled,
          data.accessStartTime,
          data.accessEndTime,
          data.accessDays
        ]
      );
      if (accessScheduleChanged && synchronizedDefaultSchedule.rowCount) {
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'ACCESS_SCHEDULE_UPDATED',
          'access_schedule',
          synchronizedDefaultSchedule.rows[0].id,
          {
            source: 'ORGANIZATION_SETTINGS',
            previousValue: {
              restrictionsEnabled: previousPolicy.accessScheduleEnabled,
              accessStartTime: previousPolicy.accessStartTime,
              accessEndTime: previousPolicy.accessEndTime,
              accessDays: previousPolicy.accessDays
            },
            newValue: {
              restrictionsEnabled: data.accessScheduleEnabled,
              accessStartTime: data.accessStartTime,
              accessEndTime: data.accessEndTime,
              accessDays: data.accessDays
            }
          }
        );
      }
      const policyVersion = await recordTenantPolicyVersion(
        client,
        auth.tenantId,
        auth.userId,
        data.policyChangeReason
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'ORGANIZATION_SETTINGS_UPDATED',
        'organization',
        auth.tenantId,
        {
          clientRequirements: [
            ...(data.requireClientDocument ? ['document'] : []),
            ...(data.requireClientEmail ? ['email'] : []),
            ...(data.requireClientAddress ? ['address'] : [])
          ],
          minimumLoanAmount: data.minimumLoanAmount,
          maximumLoanAmount: data.maximumLoanAmount,
          defaultPaymentFrequency: data.defaultPaymentFrequency,
          allowPrincipalPrepayments: data.allowPrincipalPrepayments,
          previousApprovalPolicy: {
            requireClientApproval: previousPolicy.requireClientApproval,
            ownerAutoApproveClients: previousPolicy.ownerAutoApproveClients,
            rejectedClientRetentionDays:
              previousPolicy.rejectedClientRetentionDays,
            requireLoanApproval: previousPolicy.requireLoanApproval,
            ownerAutoApproveLoans: previousPolicy.ownerAutoApproveLoans,
            minimumLoanApprovals: previousPolicy.minimumLoanApprovals,
            doubleApprovalAbove: previousPolicy.doubleApprovalAbove,
            requireOwnerApprovalAbove:
              previousPolicy.requireOwnerApprovalAbove
          },
          newApprovalPolicy: {
            requireClientApproval: data.requireClientApproval,
            ownerAutoApproveClients: data.ownerAutoApproveClients,
            rejectedClientRetentionDays: data.rejectedClientRetentionDays,
            requireLoanApproval: data.requireLoanApproval,
            ownerAutoApproveLoans: data.ownerAutoApproveLoans,
            minimumLoanApprovals: data.minimumLoanApprovals,
            doubleApprovalAbove: data.doubleApprovalAbove,
            requireOwnerApprovalAbove: data.requireOwnerApprovalAbove
          },
          policyVersion: policyVersion.version,
          policyVersionId: policyVersion.id,
          policyHash: policyVersion.configHash,
          changeReason: data.policyChangeReason,
          disbursementRequirements: {
            previous: {
              identityDocument:
                previousPolicy.requireIdentityDocumentForDisbursement,
              signedContract:
                previousPolicy.requireSignedContractForDisbursement,
              signedContractCopy:
                previousPolicy.requireSignedContractCopyForDisbursement
            },
            next: {
              identityDocument: data.requireIdentityDocumentForDisbursement,
              signedContract: data.requireSignedContractForDisbursement,
              signedContractCopy:
                data.requireSignedContractCopyForDisbursement
            }
          },
          cashModule: {
            previousEnabled: previousPolicy.cashModuleEnabled === true,
            newEnabled: data.cashModuleEnabled === true
          },
          previousCurrency: previous.rows[0]?.currency ?? null,
          newCurrency: data.currency,
          currencyAppliesTo: 'NEW_LOANS_ONLY',
          previousSessionPolicy: {
            maxSessionDurationMinutes:
              previous.rows[0]?.maxSessionDurationMinutes ?? null,
            accessScheduleEnabled:
              previous.rows[0]?.accessScheduleEnabled ?? null,
            accessStartTime: previous.rows[0]?.accessStartTime ?? null,
            accessEndTime: previous.rows[0]?.accessEndTime ?? null,
            accessDays: previous.rows[0]?.accessDays ?? null
          },
          newSessionPolicy: {
            maxSessionDurationMinutes: data.maxSessionDurationMinutes,
            accessScheduleEnabled: data.accessScheduleEnabled,
            accessStartTime: data.accessStartTime,
            accessEndTime: data.accessEndTime,
            accessDays: data.accessDays
          },
          passwordPolicy: {
            previous: {
              minimumLength: previous.rows[0]?.passwordMinimumLength ?? null,
              requireLowercase: previous.rows[0]?.passwordRequireLowercase ?? null,
              requireUppercase: previous.rows[0]?.passwordRequireUppercase ?? null,
              requireNumber: previous.rows[0]?.passwordRequireNumber ?? null,
              requireSpecial: previous.rows[0]?.passwordRequireSpecial ?? null
            },
            next: {
              minimumLength: passwordPolicy.minimumLength,
              requireLowercase: passwordPolicy.requireLowercase,
              requireUppercase: passwordPolicy.requireUppercase,
              requireNumber: passwordPolicy.requireNumber,
              requireSpecial: passwordPolicy.requireSpecial
            }
          }
        }
      );
      if (config.SUBSCRIPTION_BILLING_AUTHORITY==='ALGOBACK'
          && (previousPolicy.entityType!==data.entityType
            || previousPolicy.taxIdType!==data.taxIdType
            || previousPolicy.taxId!==data.taxId)) {
        await client.query(
          `INSERT INTO algoback_tenant_links(tenant_id,external_reference)
           SELECT $1,$1 WHERE EXISTS(
             SELECT 1 FROM subscriptions WHERE tenant_id=$1 AND billing_authority='ALGOBACK'
           ) ON CONFLICT(tenant_id) DO NOTHING`,[auth.tenantId]
        );
        await enqueueJob(client,{tenantId:auth.tenantId,jobType:'ALGOBACK_PROVISIONING',payload:{},
          idempotencyKey:provisioningJobKey({tenantId:auth.tenantId,entityType:data.entityType,
            taxIdType:data.taxIdType,taxId:data.taxId}),requestedBy:auth.userId,maxAttempts:3});
      }
      return {
        ...result.rows[0],
        policyVersion: policyVersion.version
      };
    });
    if (!updated) {
      res.status(404).json({ message: 'Empresa no encontrada.' });
      return;
    }
    if ('error' in updated) {
      if (updated.error === 'CASH_MODULE_HAS_OPEN_OPERATIONS') {
        res.status(409).json({
          code: updated.error,
          message: 'Cierra jornadas, custodias, transferencias y diferencias, y deja la bóveda en cero antes de deshabilitar Caja.'
        });
        return;
      }
      if (updated.error === 'TENANT_IDENTITY_LOCKED') {
        res.status(409).json({
          code: updated.error,
          message: 'La identidad legal del titular (tipo de cliente, cédula/RNC) ya está vinculada a la facturación y no se cambia desde el perfil. Ese cambio requiere un trámite controlado.'
        });
        return;
      }
      if (updated.error === 'TENANT_IDENTITY_INVALID') {
        res.status(422).json({ code: updated.error, message: updated.message });
        return;
      }
      if (updated.error === 'TENANT_LEGAL_NAME_REQUIRED') {
        res.status(422).json({ code: updated.error, message: updated.message });
        return;
      }
      res.status(403).json({
        message: 'Solo el propietario puede modificar el horario predeterminado mientras controle el acceso de administradores.'
      });
      return;
    }
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

/**
 * Qué identidad queda tras la edición y si se declara.
 *
 * - Tenant declarado: los tres campos no cambian si está bloqueado; si no,
 *   deben seguir siendo coherentes y no se admite «sin identificación».
 * - Tenant sin declaración (anterior a 133): puede seguir sin identificación
 *   o completarla; al completar una coherente queda declarada.
 */
export function resolveIdentityUpdate(
  previous: { entityType: string; taxIdType: string | null; taxId: string | null; identityDeclaredAt: string | null; identityLocked: boolean },
  data: { entityType?: string; taxIdType?: string | null; taxId?: string | null; legalName?: string | null }
): { entityType: string; taxIdType: string; taxId: string; declare: boolean }
  | { error: 'TENANT_IDENTITY_LOCKED' }
  | { error: 'TENANT_IDENTITY_INVALID' | 'TENANT_LEGAL_NAME_REQUIRED'; message: string } {
  const entityType = data.entityType || previous.entityType;
  const taxIdType = data.taxIdType || '';
  const taxId = (data.taxId ?? '').trim();
  const digits = taxId.replace(/\D/g, '');
  const declared = previous.identityDeclaredAt !== null;
  const changed = entityType !== previous.entityType
    || taxIdType !== (previous.taxIdType ?? '')
    || (declared ? digits : taxId) !== (previous.taxId ?? '');
  if (declared && changed && previous.identityLocked) return { error: 'TENANT_IDENTITY_LOCKED' };
  const coherent = (entityType === 'PERSON' && taxIdType === 'CEDULA' && isValidDominicanCedula(digits))
    || (entityType === 'COMPANY' && taxIdType === 'RNC' && isValidDominicanRnc(digits));
  if ((declared || coherent) && !data.legalName?.trim()) {
    return {
      error: 'TENANT_LEGAL_NAME_REQUIRED',
      message: entityType === 'PERSON'
        ? 'El nombre legal es obligatorio para una identidad declarada.'
        : 'La razón social es obligatoria para una identidad declarada.'
    };
  }
  if (declared) {
    if (!coherent) {
      return {
        error: 'TENANT_IDENTITY_INVALID',
        message: entityType === 'PERSON'
          ? 'Una persona física se identifica con una cédula válida; no se puede dejar sin identificación.'
          : 'Una empresa se identifica con un RNC válido; no se puede dejar sin identificación.'
      };
    }
    return { entityType, taxIdType, taxId: digits, declare: true };
  }
  // Sin declaración previa: se acepta lo de siempre; una identidad coherente y completa la declara.
  return { entityType, taxIdType, taxId: coherent ? digits : taxId, declare: coherent };
}

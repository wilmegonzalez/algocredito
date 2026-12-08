import { pool } from './connection.js';

/**
 * Una fila baseline cubre estructura hasta su versión, sin fingir que cada
 * upgrade histórico fue ejecutado. Bases actualizadas conservan sus filas
 * reales y producen el mismo resultado.
 */
function migrationCoverage(requiredVersions: readonly number[]) {
  return pool.query<{ version: number }>(
    `SELECT required.version
       FROM unnest($1::integer[]) AS required(version)
      WHERE EXISTS (
        SELECT 1
          FROM schema_migrations applied
         WHERE applied.version = required.version
            OR (
              applied.name ~ '^baseline_v[0-9]{3,}$'
              AND applied.version >= required.version
            )
      )
      ORDER BY required.version`,
    [requiredVersions]
  );
}

export async function assertDatabaseMigrations(): Promise<void> {
  const clientScopeCoverage = await migrationCoverage([232, 233]);
  const clientScopePolicy = await pool.query<{ present: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='clients'
       AND policyname='client_scope_232' AND permissive='RESTRICTIVE' AND cmd='ALL')
       AND to_regclass('public.client_lookup_budgets') IS NOT NULL AS present`);
  if (clientScopeCoverage.rowCount !== 2 || !clientScopePolicy.rows[0]?.present) {
    throw new Error('Faltan los contratos de autorización granular y búsqueda de clientes (232–233).');
  }

  const savingsCoverage = await migrationCoverage([234]);
  const savingsContract = await pool.query<{ present: boolean }>(
    `SELECT to_regprocedure('public.account_operational_class_authorized_234(uuid,character varying)') IS NOT NULL AS present`);
  if (savingsCoverage.rowCount !== 1 || !savingsContract.rows[0]?.present) {
    throw new Error('Falta la migración 234 de acceso a Ahorros por suscripción.');
  }

  const enablementCoverage = await migrationCoverage([174, 175]);
  const enablementStructure = await pool.query<{ present: boolean }>(
    `SELECT to_regprocedure('public.customer_accounts_schema_contract_174()') IS NOT NULL AS present`);
  if (enablementCoverage.rowCount !== 2 || !enablementStructure.rows[0]?.present) {
    throw new Error('Faltan las migraciones 174/175: habilitación institucional y evidencia de Cuentas.');
  }
  await pool.query('SELECT customer_accounts_schema_contract_174()');
  await pool.query('SELECT single_financial_operator_schema_contract_177()');
  await pool.query('SELECT independent_admin_schema_contract_179()');
  const declarationPolicies = await pool.query<{ valid: boolean }>(
    `SELECT count(*)=2 AS valid FROM pg_policies WHERE schemaname='public'
       AND tablename IN ('account_type_declarations','account_enablement_documents')
       AND policyname='tenant_isolation' AND qual LIKE '%SELECT%' AND with_check LIKE '%SELECT%'`);
  if (!declarationPolicies.rows[0]?.valid) throw new Error('Falta el contrato RLS 175 de habilitación institucional.');
  const passwordPolicyCoverage = await migrationCoverage([123]);
  const passwordPolicyStructure = await pool.query<{ valid: boolean }>(
    `SELECT COUNT(*) = 5 AS valid
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'organizations'
        AND column_name = ANY($1::text[])`,
    [[
      'password_min_length', 'password_require_lowercase',
      'password_require_uppercase', 'password_require_number',
      'password_require_special'
    ]]
  );
  if (!passwordPolicyCoverage.rowCount || !passwordPolicyStructure.rows[0]?.valid) {
    throw new Error('Falta la migración 123: política de contraseña y sesión por empresa.');
  }
  const lifecycleCoverage = await migrationCoverage([108]);
  const lifecycleStructure = await pool.query<{ valid: boolean }>(
    `SELECT to_regclass('public.saas_billing_payment_mirrors') IS NOT NULL
       AND EXISTS (SELECT 1 FROM information_schema.columns
         WHERE table_schema='public' AND table_name='algoback_subscription_links'
           AND column_name='provisioning_status') AS valid`
  );
  if (!lifecycleCoverage.rowCount || !lifecycleStructure.rows[0]?.valid) {
    throw new Error('Falta la migración 108: onboarding y ciclo de suscripción AlgoBack.');
  }
  const catalogCoverage = await migrationCoverage([107]);
  const catalogStructure = await pool.query<{ valid: boolean }>(
    `SELECT to_regclass('public.algoback_plan_catalog') IS NOT NULL
       AND to_regclass('public.algoback_plan_mappings') IS NOT NULL
       AND to_regclass('public.subscription_entitlement_snapshots') IS NOT NULL AS valid`
  );
  if (!catalogCoverage.rowCount || !catalogStructure.rows[0]?.valid) {
    throw new Error('Falta la migración 107: catálogo y entitlements AlgoBack.');
  }
  const bridgeCoverage = await migrationCoverage([106]);
  const bridgeStructure = await pool.query<{ valid: boolean }>(
    `SELECT to_regclass('public.algoback_tenant_links') IS NOT NULL
       AND to_regclass('public.algoback_subscription_links') IS NOT NULL
       AND to_regclass('public.algoback_operations') IS NOT NULL
       AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
         AND table_name='subscriptions' AND column_name='billing_authority') AS valid`
  );
  if (!bridgeCoverage.rowCount || !bridgeStructure.rows[0]?.valid) {
    throw new Error('Falta la migración 106: autoridad y puente de facturación AlgoBack.');
  }
  const [
    paymentResult,
    auditResult,
    organizationResult,
    retentionResult,
    currencyResult,
    currencyMigrationResult,
    sessionPolicyResult,
    sessionPolicyMigrationResult,
    authSessionResult,
    authSessionMigrationResult,
    clientWorkflowResult,
    clientWorkflowMigrationResult,
    accessScheduleResult,
    accessScheduleMigrationResult,
    paymentReceiptResult,
    paymentReceiptMigrationResult,
    dpopSessionResult,
    dpopSessionMigrationResult,
    legacyReceiptMigrationResult,
    financialIntegrityResult,
    financialIntegrityMigrationResult,
    roleIsolationResult,
    roleIsolationMigrationResult,
    adminVoidPermissionMigrationResult
  ] = await Promise.all([
    pool.query(
      `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'payments'
       AND column_name = ANY($1::text[])`,
      [['payment_type', 'principal_strategy']]
    ),
    pool.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'audit_logs'
         AND column_name = ANY($1::text[])`,
      [['request_id', 'ip_address', 'user_agent']]
    ),
    pool.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'organizations'
         AND column_name = ANY($1::text[])`,
      [[
        'legal_name', 'tax_id', 'contact_email', 'contact_phone', 'address',
        'require_client_document', 'require_client_email', 'require_client_address',
        'minimum_loan_amount', 'maximum_loan_amount', 'default_interest_rate',
        'default_payment_frequency', 'allow_principal_prepayments'
      ]]
    ),
    migrationCoverage([9]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
         AND column_name = 'currency'`,
      [['loans', 'payments']]
    ),
    migrationCoverage([10]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (
             table_name = 'organizations'
             AND column_name = ANY($1::text[])
           )
           OR (
             table_name = 'memberships'
             AND column_name = 'preferred_session_duration_minutes'
           )
         )`,
      [[
        'max_session_duration_minutes', 'access_schedule_enabled',
        'access_start_time', 'access_end_time', 'access_days'
      ]]
    ),
    migrationCoverage([11]),
    pool.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'auth_sessions'
         AND column_name = ANY($1::text[])`,
      [[
        'id', 'tenant_id', 'membership_id', 'user_id', 'auth_version',
        'issued_at', 'expires_at', 'last_seen_at', 'revoked_at',
        'revoked_reason', 'ip_address', 'user_agent'
      ]]
    ),
    migrationCoverage([12]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (
             table_name = 'clients'
             AND column_name = ANY($1::text[])
           )
           OR (
             table_name = 'loans'
             AND column_name = 'assigned_to'
           )
           OR (
             table_name = 'payments'
             AND column_name = ANY($2::text[])
           )
         )`,
      [
        [
          'approval_status', 'created_by', 'reviewed_by', 'reviewed_at',
          'review_notes', 'assigned_to'
        ],
        [
          'idempotency_key', 'request_fingerprint', 'device_id',
          'latitude', 'longitude', 'evidence_urls'
        ]
      ]
    ),
    migrationCoverage([13]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (
             table_name = 'memberships'
             AND column_name = ANY($1::text[])
           )
           OR (
             table_name = 'organizations'
             AND column_name = 'default_access_schedule_id'
           )
           OR table_name = ANY($2::text[])
         )`,
      [
        ['access_schedule_id', 'bypass_schedule_restrictions'],
        ['access_schedules', 'access_schedule_exceptions']
      ]
    ),
    migrationCoverage([14]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (
             table_name = 'payments'
             AND column_name = ANY($1::text[])
           )
           OR table_name = 'payment_receipts'
         )`,
      [[
        'status', 'classification', 'operational_date',
        'balance_before', 'balance_after'
      ]]
    ),
    migrationCoverage([15]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (
             table_name = 'auth_sessions'
             AND column_name = ANY($1::text[])
           )
           OR table_name = ANY($2::text[])
         )`,
      [
        [
          'key_thumbprint', 'public_jwk', 'refresh_family_id',
          'current_refresh_token_hash', 'refresh_expires_at',
          'dpop_nonce', 'device_name', 'last_ip_address'
        ],
        ['auth_refresh_tokens', 'dpop_proofs']
      ]
    ),
    migrationCoverage([16]),
    migrationCoverage([17]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (
             table_name = 'payments'
             AND column_name = ANY($1::text[])
           )
           OR (
             table_name = 'payment_allocations'
             AND column_name = 'installment_number_snapshot'
           )
           OR table_name = 'payment_financial_snapshots'
         )`,
      [['voided_at', 'voided_by', 'void_reason']]
    ),
    migrationCoverage([18]),
    pool.query(
      `SELECT 1
       FROM pg_constraint
       WHERE conrelid = 'roles'::regclass
         AND conname = 'roles_tenant_id_name_key'`
    ),
    migrationCoverage([19]),
    migrationCoverage([20])
  ]);
  const paymentColumns = new Set(paymentResult.rows.map((row) => row.column_name));
  const missingPayments = ['payment_type', 'principal_strategy']
    .filter((column) => !paymentColumns.has(column));
  if (missingPayments.length) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_006_principal_prepayments.sql antes de iniciar el backend.'
    );
  }
  const auditColumns = new Set(auditResult.rows.map((row) => row.column_name));
  const missingAudit = ['request_id', 'ip_address', 'user_agent']
    .filter((column) => !auditColumns.has(column));
  if (missingAudit.length) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_007_audit_center.sql antes de iniciar el backend.'
    );
  }
  const organizationColumns = new Set(
    organizationResult.rows.map((row) => row.column_name)
  );
  const requiredOrganizationColumns = [
    'legal_name', 'tax_id', 'contact_email', 'contact_phone', 'address',
    'require_client_document', 'require_client_email', 'require_client_address',
    'minimum_loan_amount', 'maximum_loan_amount', 'default_interest_rate',
    'default_payment_frequency', 'allow_principal_prepayments'
  ];
  const missingOrganization = requiredOrganizationColumns
    .filter((column) => !organizationColumns.has(column));
  if (missingOrganization.length) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_008_profile_company_policies.sql antes de iniciar el backend.'
    );
  }
  if (!retentionResult.rowCount) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_009_audit_retention.sql antes de iniciar el backend.'
    );
  }
  const currencyTables = new Set(currencyResult.rows.map((row) => row.table_name));
  if (
    !currencyMigrationResult.rowCount
    || !currencyTables.has('loans')
    || !currencyTables.has('payments')
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_010_trial_currency_history.sql antes de iniciar el backend.'
    );
  }
  const sessionPolicyColumns = new Set(
    sessionPolicyResult.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredSessionPolicyColumns = [
    'organizations.max_session_duration_minutes',
    'organizations.access_schedule_enabled',
    'organizations.access_start_time',
    'organizations.access_end_time',
    'organizations.access_days',
    'memberships.preferred_session_duration_minutes'
  ];
  if (
    !sessionPolicyMigrationResult.rowCount
    || requiredSessionPolicyColumns.some(
      (column) => !sessionPolicyColumns.has(column)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_011_session_policies.sql antes de iniciar el backend.'
    );
  }
  const authSessionColumns = new Set(
    authSessionResult.rows.map((row) => row.column_name)
  );
  const requiredAuthSessionColumns = [
    'id', 'tenant_id', 'membership_id', 'user_id', 'auth_version',
    'issued_at', 'expires_at', 'last_seen_at', 'revoked_at',
    'revoked_reason', 'ip_address', 'user_agent'
  ];
  if (
    !authSessionMigrationResult.rowCount
    || requiredAuthSessionColumns.some(
      (column) => !authSessionColumns.has(column)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_012_revocable_jwt_sessions.sql antes de iniciar el backend.'
    );
  }
  const clientWorkflowColumns = new Set(
    clientWorkflowResult.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredClientWorkflowColumns = [
    'clients.approval_status', 'clients.created_by', 'clients.reviewed_by',
    'clients.reviewed_at', 'clients.review_notes', 'clients.assigned_to',
    'loans.assigned_to', 'payments.idempotency_key',
    'payments.request_fingerprint', 'payments.device_id',
    'payments.latitude', 'payments.longitude', 'payments.evidence_urls'
  ];
  if (
    !clientWorkflowMigrationResult.rowCount
    || requiredClientWorkflowColumns.some(
      (column) => !clientWorkflowColumns.has(column)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_013_client_approval_mobile_collections.sql antes de iniciar el backend.'
    );
  }
  const accessScheduleColumns = new Set(
    accessScheduleResult.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredAccessScheduleColumns = [
    'organizations.default_access_schedule_id',
    'memberships.access_schedule_id',
    'memberships.bypass_schedule_restrictions',
    'access_schedules.id',
    'access_schedule_exceptions.id'
  ];
  if (
    !accessScheduleMigrationResult.rowCount
    || requiredAccessScheduleColumns.some(
      (column) => !accessScheduleColumns.has(column)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_014_reusable_access_schedules.sql antes de iniciar el backend.'
    );
  }
  const paymentReceiptColumns = new Set(
    paymentReceiptResult.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredPaymentReceiptColumns = [
    'payments.status', 'payments.classification',
    'payments.operational_date', 'payments.balance_before',
    'payments.balance_after', 'payment_receipts.id',
    'payment_receipts.snapshot'
  ];
  if (
    !paymentReceiptMigrationResult.rowCount
    || requiredPaymentReceiptColumns.some(
      (column) => !paymentReceiptColumns.has(column)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_015_payment_dates_and_receipts.sql antes de iniciar el backend.'
    );
  }
  const dpopSessionColumns = new Set(
    dpopSessionResult.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredDpopSessionColumns = [
    'auth_sessions.key_thumbprint', 'auth_sessions.public_jwk',
    'auth_sessions.refresh_family_id',
    'auth_sessions.current_refresh_token_hash',
    'auth_sessions.refresh_expires_at', 'auth_sessions.dpop_nonce',
    'auth_sessions.device_name', 'auth_sessions.last_ip_address',
    'auth_refresh_tokens.id', 'dpop_proofs.jti'
  ];
  if (
    !dpopSessionMigrationResult.rowCount
    || requiredDpopSessionColumns.some(
      (column) => !dpopSessionColumns.has(column)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_016_dpop_bound_sessions.sql antes de iniciar el backend.'
    );
  }
  if (!legacyReceiptMigrationResult.rowCount) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_017_legacy_payment_receipts.sql antes de iniciar el backend.'
    );
  }
  const financialIntegrityColumns = new Set(
    financialIntegrityResult.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredFinancialIntegrityColumns = [
    'payments.voided_at', 'payments.voided_by', 'payments.void_reason',
    'payment_allocations.installment_number_snapshot',
    'payment_financial_snapshots.tenant_id',
    'payment_financial_snapshots.payment_id',
    'payment_financial_snapshots.loan_state',
    'payment_financial_snapshots.installments_state'
  ];
  if (
    !financialIntegrityMigrationResult.rowCount
    || requiredFinancialIntegrityColumns.some(
      (column) => !financialIntegrityColumns.has(column)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_018_financial_integrity_and_payment_voids.sql antes de iniciar el backend.'
    );
  }
  if (!roleIsolationResult.rowCount || !roleIsolationMigrationResult.rowCount) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_019_role_tenant_isolation.sql antes de iniciar el backend.'
    );
  }
  if (!adminVoidPermissionMigrationResult.rowCount) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_020_admin_payment_void_permission.sql antes de iniciar el backend.'
    );
  }
  const [mfaMigration, mfaSchema] = await Promise.all([
    migrationCoverage([21]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (table_name = 'organizations' AND column_name = 'require_mfa_for_all_users')
           OR (table_name = 'memberships' AND column_name = 'mfa_enabled')
           OR (table_name = 'auth_sessions' AND column_name = 'mfa_verified_at')
           OR table_name = ANY($1::text[])
         )`,
      [['mfa_recovery_codes', 'mfa_preauth_challenges', 'security_notifications']]
    )
  ]);
  const mfaObjects = new Set(
    mfaSchema.rows.map((row) => `${row.table_name}.${row.column_name}`)
  );
  const requiredMfaObjects = [
    'organizations.require_mfa_for_all_users',
    'memberships.mfa_enabled',
    'auth_sessions.mfa_verified_at',
    'mfa_recovery_codes.id',
    'mfa_preauth_challenges.id',
    'security_notifications.id'
  ];
  if (
    !mfaMigration.rowCount
    || requiredMfaObjects.some((object) => !mfaObjects.has(object))
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_021_totp_mfa.sql antes de iniciar el backend.'
    );
  }
  const [identityMigration, identitySchema] = await Promise.all([
    migrationCoverage([22]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (table_name = 'users' AND column_name = 'username')
           OR (
             table_name = 'clients'
             AND column_name = ANY($1::text[])
           )
           OR (
             table_name = 'subscriptions'
             AND column_name = 'trial_loan_limit'
           )
           OR table_name = 'trial_loan_usage'
         )`,
      [[
        'document_type', 'issuing_country',
        'normalized_email', 'normalized_document_number'
      ]]
    )
  ]);
  const identityObjects = new Set(
    identitySchema.rows.map((row) => `${row.table_name}.${row.column_name}`)
  );
  const requiredIdentityObjects = [
    'users.username',
    'clients.document_type',
    'clients.issuing_country',
    'clients.normalized_email',
    'clients.normalized_document_number',
    'subscriptions.trial_loan_limit',
    'trial_loan_usage.id'
  ];
  if (
    !identityMigration.rowCount
    || requiredIdentityObjects.some((object) => !identityObjects.has(object))
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta primero algocredito_preflight_022_identity_clients_trial.sql y luego algocredito_upgrade_022_identity_clients_trial_limits.sql.'
    );
  }
  const [loanWorkflowMigration, loanWorkflowSchema] = await Promise.all([
    migrationCoverage([23]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (
             table_name = 'organizations'
             AND column_name = ANY($1::text[])
           )
           OR (
             table_name = 'loans'
             AND column_name = ANY($2::text[])
           )
           OR table_name = ANY($3::text[])
         )`,
      [
        [
          'require_identity_document_for_disbursement',
          'require_signed_contract_for_disbursement',
          'require_signed_contract_copy_for_disbursement'
        ],
        [
          'planned_first_payment_date', 'approved_at', 'approved_by',
          'disbursed_at', 'disbursed_by', 'terms_revision',
          'guarantees', 'charges'
        ],
        [
          'stored_files', 'client_identity_documents',
          'loan_contract_templates', 'loan_contracts',
          'loan_disbursements'
        ]
      ]
    )
  ]);
  const loanWorkflowObjects = new Set(
    loanWorkflowSchema.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredLoanWorkflowObjects = [
    'organizations.require_identity_document_for_disbursement',
    'organizations.require_signed_contract_for_disbursement',
    'organizations.require_signed_contract_copy_for_disbursement',
    'loans.planned_first_payment_date',
    'loans.approved_at',
    'loans.approved_by',
    'loans.disbursed_at',
    'loans.disbursed_by',
    'loans.terms_revision',
    'loans.guarantees',
    'loans.charges',
    'stored_files.id',
    'client_identity_documents.id',
    'loan_contract_templates.id',
    'loan_contracts.id',
    'loan_disbursements.id'
  ];
  if (
    !loanWorkflowMigration.rowCount
    || requiredLoanWorkflowObjects.some(
      (object) => !loanWorkflowObjects.has(object)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_preflight_023_documents_contracts_disbursement.sql y luego algocredito_upgrade_023_documents_contracts_disbursement.sql.'
    );
  }
  const deploymentIdentityMigration = await migrationCoverage([24]);
  if (!deploymentIdentityMigration.rowCount) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_preflight_024_deployment_usernames.sql y luego algocredito_upgrade_024_deployment_usernames.sql.'
    );
  }
  const [workflowMigration, workflowSchema] = await Promise.all([
    migrationCoverage([25]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (
             table_name = 'users'
             AND column_name = ANY($1::text[])
           )
           OR (
             table_name = 'loan_contracts'
             AND column_name = ANY($2::text[])
           )
           OR table_name = ANY($3::text[])
         )`,
      [
        ['given_name', 'family_name'],
        ['is_archived', 'archived_at', 'archived_by', 'archive_reason'],
        ['client_approval_events', 'loan_supporting_documents']
      ]
    )
  ]);
  const workflowObjects = new Set(
    workflowSchema.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredWorkflowObjects = [
    'users.given_name',
    'users.family_name',
    'loan_contracts.is_archived',
    'loan_contracts.archived_at',
    'loan_contracts.archived_by',
    'loan_contracts.archive_reason',
    'client_approval_events.id',
    'loan_supporting_documents.id'
  ];
  if (
    !workflowMigration.rowCount
    || requiredWorkflowObjects.some(
      (object) => !workflowObjects.has(object)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_025_workflows_documents_search.sql.'
    );
  }
  const [creditOperationsMigration, creditOperationsSchema] = await Promise.all([
    migrationCoverage([26]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (
             table_name = 'loans'
             AND column_name = ANY($1::text[])
           )
           OR (
             table_name = 'installments'
             AND column_name = 'is_active'
           )
           OR (
             table_name = 'loan_disbursements'
             AND column_name = 'status'
           )
           OR table_name = ANY($2::text[])
         )`,
      [
        [
          'product_id', 'product_snapshot', 'calculation_method',
          'predecessor_loan_id', 'workout_id'
        ],
        [
          'loan_products', 'guarantors', 'loan_guarantors',
          'collateral_assets', 'loan_collateral', 'guarantee_documents',
          'collection_actions', 'payment_promises', 'payment_agreements',
          'loan_workouts', 'financial_reversals'
        ]
      ]
    )
  ]);
  const creditOperationsObjects = new Set(
    creditOperationsSchema.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredCreditOperationsObjects = [
    'loans.product_id', 'loans.product_snapshot',
    'loans.calculation_method', 'loans.predecessor_loan_id',
    'loans.workout_id', 'installments.is_active',
    'loan_disbursements.status', 'loan_products.id',
    'guarantors.id', 'loan_guarantors.id', 'collateral_assets.id',
    'loan_collateral.id', 'guarantee_documents.id',
    'collection_actions.id', 'payment_promises.id',
    'payment_agreements.id', 'loan_workouts.id',
    'loan_workouts.document_number',
    'loan_workouts.document_snapshot',
    'loan_workouts.document_sha256',
    'financial_reversals.id'
  ];
  if (
    !creditOperationsMigration.rowCount
    || requiredCreditOperationsObjects.some(
      (object) => !creditOperationsObjects.has(object)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_026_loan_products_guarantees_collections_workouts.sql.'
    );
  }
  const [notificationMigration, notificationSchema] = await Promise.all([
    migrationCoverage([27]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
         AND column_name = ANY($2::text[])`,
      [
        [
          'notification_event_settings',
          'notification_outbox',
          'notifications'
        ],
        [
          'id', 'event_type', 'audiences', 'deduplication_key',
          'recipient_user_id', 'read_at'
        ]
      ]
    )
  ]);
  const notificationObjects = new Set(
    notificationSchema.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredNotificationObjects = [
    'notification_event_settings.event_type',
    'notification_event_settings.audiences',
    'notification_outbox.id',
    'notification_outbox.deduplication_key',
    'notifications.id',
    'notifications.recipient_user_id',
    'notifications.read_at'
  ];
  if (
    !notificationMigration.rowCount
    || requiredNotificationObjects.some(
      (object) => !notificationObjects.has(object)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_027_notifications_reports.sql.'
    );
  }
  const [policyMigration, policySchema] = await Promise.all([
    migrationCoverage([28]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (
             table_name = 'organizations'
             AND column_name = ANY($1::text[])
           )
           OR (
             table_name = ANY($2::text[])
             AND column_name = ANY($3::text[])
           )
           OR table_name = ANY($4::text[])
         )`,
      [
        [
          'require_client_approval', 'owner_auto_approve_clients',
          'require_loan_approval', 'owner_auto_approve_loans',
          'minimum_loan_approvals', 'double_approval_above',
          'require_owner_approval_above', 'current_policy_version_id'
        ],
        ['clients', 'loans'],
        ['policy_version_id', 'policy_snapshot'],
        ['tenant_policy_versions', 'loan_approval_decisions']
      ]
    )
  ]);
  const policyObjects = new Set(
    policySchema.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredPolicyObjects = [
    'organizations.require_client_approval',
    'organizations.require_loan_approval',
    'organizations.minimum_loan_approvals',
    'organizations.current_policy_version_id',
    'clients.policy_version_id',
    'clients.policy_snapshot',
    'loans.policy_version_id',
    'loans.policy_snapshot',
    'tenant_policy_versions.id',
    'loan_approval_decisions.id'
  ];
  if (
    !policyMigration.rowCount
    || requiredPolicyObjects.some((object) => !policyObjects.has(object))
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_028_central_tenant_policies.sql.'
    );
  }
  const [clientLifecycleMigration, clientLifecycleSchema] = await Promise.all([
    migrationCoverage([29]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema='public'
         AND (
           (
             table_name='clients'
             AND column_name=ANY($1::text[])
           )
           OR (
             table_name='organizations'
             AND column_name='rejected_client_retention_days'
           )
           OR table_name='client_lifecycle_tombstones'
         )`,
      [[
        'is_archived', 'archived_at', 'archived_by', 'archive_reason',
        'is_anonymized', 'anonymized_at', 'anonymized_by'
      ]]
    )
  ]);
  const lifecycleObjects = new Set(
    clientLifecycleSchema.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  const requiredLifecycleObjects = [
    'organizations.rejected_client_retention_days',
    'clients.is_archived',
    'clients.archived_at',
    'clients.archived_by',
    'clients.archive_reason',
    'clients.is_anonymized',
    'clients.anonymized_at',
    'clients.anonymized_by',
    'client_lifecycle_tombstones.id'
  ];
  if (
    !clientLifecycleMigration.rowCount
    || requiredLifecycleObjects.some(
      (object) => !lifecycleObjects.has(object)
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_029_rejected_client_lifecycle.sql.'
    );
  }
  const [notificationPreferenceMigration, notificationPreferenceSchema] =
    await Promise.all([
      migrationCoverage([30]),
      pool.query(
        `SELECT table_name, column_name
         FROM information_schema.columns
         WHERE table_schema='public'
           AND (
             (
               table_name='notification_event_settings'
               AND column_name=ANY($1::text[])
             )
             OR table_name='notification_user_preferences'
           )`,
        [['is_mandatory', 'advance_days']]
      )
    ]);
  const notificationPreferenceObjects = new Set(
    notificationPreferenceSchema.rows.map(
      (row) => `${row.table_name}.${row.column_name}`
    )
  );
  if (
    !notificationPreferenceMigration.rowCount
    || !notificationPreferenceObjects.has(
      'notification_event_settings.is_mandatory'
    )
    || !notificationPreferenceObjects.has(
      'notification_event_settings.advance_days'
    )
    || !notificationPreferenceObjects.has(
      'notification_user_preferences.user_id'
    )
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_030_notification_preferences.sql.'
    );
  }
  const [amortizationMigration, allocationSchema] = await Promise.all([
    migrationCoverage([31]),
    pool.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema='public'
         AND table_name='payment_allocations'
         AND column_name=ANY($1::text[])`,
      [[
        'principal_amount',
        'interest_amount',
        'late_fee_amount',
        'charges_amount',
        'other_amount'
      ]]
    )
  ]);
  const allocationColumns = new Set(
    allocationSchema.rows.map((row) => row.column_name)
  );
  if (
    !amortizationMigration.rowCount
    || [
      'principal_amount',
      'interest_amount',
      'late_fee_amount',
      'charges_amount',
      'other_amount'
    ].some((column) => !allocationColumns.has(column))
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_031_amortization_schedule_views.sql.'
    );
  }
  const amortizationCorrection = await migrationCoverage([32]);
  if (!amortizationCorrection.rowCount) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_032_amortization_voided_backfill.sql.'
    );
  }
  const [agingMigration, agingObjects] = await Promise.all([
    migrationCoverage([33]),
    pool.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema='public'
         AND table_name=ANY($1::text[])`,
      [[
        'portfolio_aging_buckets',
        'portfolio_aging_snapshot_runs',
        'portfolio_aging_snapshot_loans'
      ]]
    )
  ]);
  if (!agingMigration.rowCount || agingObjects.rowCount !== 3) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_033_portfolio_aging.sql.'
    );
  }
  const [segmentationMigration, segmentationObjects, geographyColumns] =
    await Promise.all([
      migrationCoverage([34]),
      pool.query(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name = ANY($1::text[])`,
        [[
          'portfolio_segments',
          'portfolio_targets',
          'portfolio_target_members',
          'portfolio_assignment_jobs',
          'portfolio_assignment_job_items',
          'loan_portfolio_assignments'
        ]]
      ),
      pool.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'clients'
           AND column_name = ANY($1::text[])`,
        [['province', 'municipality', 'sector']]
      )
    ]);
  if (
    !segmentationMigration.rowCount
    || segmentationObjects.rowCount !== 6
    || geographyColumns.rowCount !== 3
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_034_portfolio_segmentation_assignments.sql.'
    );
  }
  const [goalsMigration, goalsObjects] = await Promise.all([
    migrationCoverage([35]),
    pool.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])`,
      [[
        'collection_goals',
        'collection_goal_portfolio_snapshots',
        'collection_goal_progress_snapshots'
      ]]
    )
  ]);
  if (!goalsMigration.rowCount || goalsObjects.rowCount !== 3) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_035_monthly_collection_goals.sql.'
    );
  }
  const [rateMigration, rateObjects, rateColumns] = await Promise.all([
    migrationCoverage([36]),
    pool.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])`,
      [[
        'portfolio_rate_snapshot_runs',
        'portfolio_rate_snapshot_loans'
      ]]
    ),
    pool.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'loans'
         AND column_name = ANY($1::text[])`,
      [[
        'interest_rate_type', 'interest_rate_basis',
        'interest_rate_periodicity', 'interest_rate_day_count',
        'interest_rate_effective_from'
      ]]
    )
  ]);
  if (
    !rateMigration.rowCount
    || rateObjects.rowCount !== 2
    || rateColumns.rowCount !== 5
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_036_weighted_portfolio_interest_rate.sql.'
    );
  }
  const [goalAttributionMigration, goalAttributionColumns] =
    await Promise.all([
      migrationCoverage([37]),
      pool.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'payments'
           AND column_name = ANY($1::text[])`,
        [[
          'recorded_by', 'collected_by', 'responsible_user_id',
          'collector_is_recorder', 'attribution_source',
          'attribution_reason', 'attribution_regularized_by',
          'attribution_regularized_at',
          'attribution_regularization_reason'
        ]]
      )
    ]);
  if (
    !goalAttributionMigration.rowCount
    || goalAttributionColumns.rowCount !== 9
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_037_collection_goal_attribution.sql.'
    );
  }
  const [strictMonthMigration, strictMonthConstraint, attributionTrigger] =
    await Promise.all([
      migrationCoverage([38]),
      pool.query(
        `SELECT 1
         FROM pg_constraint
         WHERE conrelid = 'collection_goals'::regclass
           AND conname = 'collection_goals_full_month_038'`
      ),
      pool.query(
        `SELECT 1
         FROM pg_trigger
         WHERE tgrelid = 'payments'::regclass
           AND tgname = 'normalize_payment_attribution_038'
           AND NOT tgisinternal`
      )
    ]);
  if (
    !strictMonthMigration.rowCount
    || !strictMonthConstraint.rowCount
    || !attributionTrigger.rowCount
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_038_strict_monthly_goals.sql.'
    );
  }
  const [geolocationMigration, geolocationObjects, geolocationPolicies] =
    await Promise.all([
      migrationCoverage([39]),
      pool.query(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name = ANY($1::text[])`,
        [['tenant_geolocation_settings', 'geolocation_records']]
      ),
      pool.query(
        `SELECT polname
         FROM pg_policy
         WHERE polrelid = ANY($1::regclass[])
           AND polname = 'tenant_isolation'`,
        [[
          'tenant_geolocation_settings',
          'geolocation_records'
        ]]
      )
    ]);
  if (
    !geolocationMigration.rowCount
    || geolocationObjects.rowCount !== 2
    || geolocationPolicies.rowCount !== 2
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_039_secure_geolocation_foundation.sql.'
    );
  }
  const [namedGeolocationMigration, namedGeolocationColumn, namedGeolocationIndex] =
    await Promise.all([
      migrationCoverage([40]),
      pool.query(
        `SELECT 1
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'geolocation_records'
           AND column_name = 'location_label'
           AND is_nullable = 'NO'`
      ),
      pool.query(
        `SELECT 1
         FROM pg_class
         WHERE oid = to_regclass('public.geolocation_current_client_label_key')`
      )
    ]);
  if (
    !namedGeolocationMigration.rowCount
    || !namedGeolocationColumn.rowCount
    || !namedGeolocationIndex.rowCount
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta algocredito_upgrade_040_named_geolocation_records.sql.'
    );
  }
  const [
    branchMigrations,
    branchObjects,
    branchColumns,
    branchAuditPolicy
  ] = await Promise.all([
    migrationCoverage([41, 42, 43, 44, 45, 46, 47]),
    pool.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])`,
      [[
        'branches',
        'user_branch_assignments',
        'client_branch_transfers',
        'loan_branch_transfers',
        'collection_goal_branch_scopes'
      ]]
    ),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (table_name = 'clients'
             AND column_name IN ('origin_branch_id', 'servicing_branch_id'))
           OR (table_name = 'loans'
             AND column_name IN ('origin_branch_id', 'servicing_branch_id'))
           OR (table_name = 'payments'
             AND column_name = 'collection_branch_id')
           OR (table_name = 'audit_logs'
             AND column_name = 'branch_id')
         )`
    ),
    pool.query(
      `SELECT 1
       FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename = 'audit_logs'
         AND policyname = 'branch_scope_select_046'
         AND permissive = 'RESTRICTIVE'
         AND cmd = 'SELECT'`
    )
  ]);
  if (
    branchMigrations.rowCount !== 7
    || branchObjects.rowCount !== 5
    || branchColumns.rowCount !== 6
    || !branchAuditPolicy.rowCount
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta los upgrades 041 a 047 del módulo de sucursales.'
    );
  }
  const [
    cashMigrations,
    cashObjects,
    cashPaymentColumns,
    cashTenantPolicies
  ] = await Promise.all([
    migrationCoverage([48, 49, 50]),
    pool.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])`,
      [[
        'cash_settings',
        'tenant_payment_methods',
        'cash_registers',
        'cash_sessions',
        'cash_movements',
        'cash_session_closures',
        'cash_session_closure_lines',
        'cash_reconciliation_differences',
        'cash_post_closure_adjustments',
        'cash_evidence_documents'
      ]]
    ),
    pool.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'payments'
         AND column_name = ANY($1::text[])`,
      [[
        'cash_session_id',
        'cash_register_id',
        'payment_channel',
        'cash_link_status',
        'synchronized_at'
      ]]
    ),
    pool.query(
      `SELECT tablename
       FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename = ANY($1::text[])
         AND policyname = 'tenant_isolation'`,
      [[
        'cash_registers',
        'cash_sessions',
        'cash_movements',
        'cash_session_closures',
        'cash_reconciliation_differences',
        'cash_evidence_documents'
      ]]
    )
  ]);
  if (
    cashMigrations.rowCount !== 3
    || cashObjects.rowCount !== 10
    || cashPaymentColumns.rowCount !== 5
    || cashTenantPolicies.rowCount !== 6
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta los upgrades 048, 049 y 050 de Caja y conciliación.'
    );
  }

  // Oficial de negocios: la elegibilidad para recibir cartera dejó de salir
  // del rol y pasó a una asignación explícita. Sin estos objetos, el
  // backend aceptaría asignaciones que la base ya no puede validar.
  const [officerObjects, officerFunction] = await Promise.all([
    pool.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])`,
      [[
        'business_officer_assignments',
        'portfolio_officer_history',
        'portfolio_transfers',
        'business_officer_backfill_review'
      ]]
    ),
    pool.query(
      `SELECT 1 FROM pg_proc WHERE proname = 'business_officer_is_eligible_070'`
    )
  ]);
  if (officerObjects.rowCount !== 4 || !officerFunction.rowCount) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta '
      + 'algocredito_upgrade_070_business_officer_and_portfolio_transfer.sql.'
    );
  }

  const [internalMigration, internalObjects, suspensionColumns, internalPolicies] =
    await Promise.all([
      migrationCoverage([71]),
      pool.query(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name = ANY($1::text[])`,
        [[
          'subscription_trial_periods',
          'internal_platform_nonces',
          'internal_platform_idempotency',
          'internal_platform_audit_log'
        ]]
      ),
      pool.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema='public' AND table_name='organizations'
           AND column_name = ANY($1::text[])`,
        [[
          'platform_suspended_at',
          'platform_suspended_by',
          'platform_suspension_reason'
        ]]
      ),
      pool.query(
        `SELECT tablename
         FROM pg_policies
         WHERE schemaname='public'
           AND tablename = ANY($1::text[])
           AND policyname='tenant_isolation'`,
        [['subscription_trial_periods', 'internal_platform_idempotency']]
      )
    ]);
  if (
    !internalMigration.rowCount
    || internalObjects.rowCount !== 4
    || suspensionColumns.rowCount !== 3
    || internalPolicies.rowCount !== 2
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta '
      + 'algocredito_upgrade_071_internal_platform_api.sql.'
    );
  }

  // App móvil: el refresh token viaja en el cuerpo JSON en vez de la cookie
  // HttpOnly de navegador. Sin esta columna, sendSession() no puede saber
  // por qué canal responder y el arranque debe bloquearse.
  const [mobileClientMigration, mobileClientColumns, mfaClientColumns] =
    await Promise.all([
      migrationCoverage([72]),
      pool.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'auth_sessions'
           AND column_name = 'client_type'`
      ),
      pool.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'mfa_preauth_challenges'
           AND column_name = 'client_type'`
      )
    ]);
  if (
    !mobileClientMigration.rowCount
    || !mobileClientColumns.rowCount
    || !mfaClientColumns.rowCount
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta '
      + 'algocredito_upgrade_072_mobile_client_sessions.sql.'
    );
  }

  // Recibo y bandeja de notificaciones: el tamaño de papel lo leen por igual
  // la impresión y el PDF, y la poda evita que la bandeja crezca sin fin.
  const [receiptPaper, notificationPruning] = await Promise.all([
    pool.query(
      `SELECT 1
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'organizations'
         AND column_name = 'receipt_paper_size'`
    ),
    pool.query(
      `SELECT 1 FROM pg_proc WHERE proname = 'prune_notifications_075'`
    )
  ]);
  if (!receiptPaper.rowCount) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta '
      + 'algocredito_upgrade_073_receipt_paper_size.sql.'
    );
  }
  if (!notificationPruning.rowCount) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta '
      + 'algocredito_upgrade_075_notification_retention.sql.'
    );
  }

  const [mobilePushMigration, mobilePushObjects] = await Promise.all([
    migrationCoverage([79]),
    pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
         AND column_name = ANY($2::text[])`,
      [
        ['mobile_push_devices', 'notification_push_deliveries'],
        [
          'auth_session_id', 'token_hash', 'token_ciphertext',
          'notification_id', 'device_id', 'status'
        ]
      ]
    )
  ]);
  const pushSchema = new Set(
    mobilePushObjects.rows.map((row) => `${row.table_name}.${row.column_name}`)
  );
  const requiredPushSchema = [
    'mobile_push_devices.auth_session_id',
    'mobile_push_devices.token_hash',
    'mobile_push_devices.token_ciphertext',
    'notification_push_deliveries.notification_id',
    'notification_push_deliveries.device_id',
    'notification_push_deliveries.status'
  ];
  if (
    !mobilePushMigration.rowCount
    || requiredPushSchema.some((item) => !pushSchema.has(item))
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta '
      + 'algocredito_upgrade_079_mobile_push.sql.'
    );
  }

  const [subscriptionStoreMigration, subscriptionStoreObjects, subscriptionColumns] =
    await Promise.all([
      migrationCoverage([85]),
      pool.query(
        `SELECT table_name
           FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = ANY($1::text[])`,
        [[
          'plan_store_products',
          'subscription_purchase_intents',
          'subscription_purchase_events',
          'subscription_webhook_routes'
        ]]
      ),
      pool.query(
        `SELECT column_name
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'subscriptions'
            AND column_name = ANY($1::text[])`,
        [[
          'billing_cycle', 'auto_renew', 'cancel_at_period_end',
          'grace_period_ends_at', 'provider_product_id', 'last_verified_at'
        ]]
      )
    ]);
  if (
    !subscriptionStoreMigration.rowCount
    || subscriptionStoreObjects.rowCount !== 4
    || subscriptionColumns.rowCount !== 6
  ) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta '
      + 'algocredito_upgrade_085_mobile_saas_subscriptions.sql.'
    );
  }

  const [agendaMigration, agendaTable] = await Promise.all([
    migrationCoverage([90]),
    pool.query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = 'agenda_tasks'`
    )
  ]);
  if (!agendaMigration.rowCount || !agendaTable.rowCount) {
    throw new Error(
      'La base de datos está desactualizada. Ejecuta '
      + 'algocredito_upgrade_090_operational_agenda.sql.'
    );
  }
}

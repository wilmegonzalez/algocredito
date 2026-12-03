import { clientNameSql } from '../../shared/client-display-name.js';
/**
 * A qué revisión pertenece cada evento auditado.
 *
 * La auditoría servía una sola lista para necesidades distintas: quien revisa
 * operaciones financieras tenía que atravesar cientos de renovaciones de
 * sesión, y quien investiga un incidente de seguridad no encontraba los
 * accesos entre desembolsos y asientos contables.
 *
 * La clasificación vive aquí y solo aquí porque el filtro, el contador de cada
 * sección y el control de permisos leen la misma lista. Con dos copias, la
 * cifra de una tarjeta y el listado que abre dejarían de coincidir, que es
 * exactamente lo que nadie perdona en una auditoría.
 *
 * Nada de esto cambia lo que se registra: el evento se guarda igual y con los
 * mismos campos. Esto solo decide dónde se lee.
 */

export const AUDIT_SECTIONS = [
  'INTERNAL', 'SECURITY', 'ADMIN', 'SYSTEM'
] as const;

export type AuditSection = typeof AUDIT_SECTIONS[number] | '';

/** El permiso que hace falta para ver cada sección. */
export const AUDIT_SECTION_PERMISSION: Record<
  Exclude<AuditSection, ''>, string
> = {
  INTERNAL: 'audit.view',
  ADMIN: 'audit.view',
  SECURITY: 'audit.security.view',
  SYSTEM: 'audit.system.view'
};

/*
 * Autenticación, sesiones y credenciales.
 *
 * Aquí va lo que responde «quién entró, desde dónde y con qué». Los cambios de
 * rol y de permisos NO están aquí sino en administración: mezclarlos convertía
 * la sección en un cajón donde el intento de acceso fallido se perdía entre
 * ajustes de configuración.
 */
const SECURITY_ACTIONS = new Set([
  'LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGOUT', 'ORGANIZATION_SWITCHED',
  'PASSKEY_OPERATION_DENIED', 'PASSKEY_REGISTERED', 'PASSKEY_REAUTHENTICATED', 'PASSKEY_RENAMED', 'PASSKEY_REVOKED', 'PASSKEY_COUNTER_ANOMALY',
  'SESSION_CREATED', 'SESSION_REVOKED', 'OTHER_SESSIONS_REVOKED',
  'USER_SESSION_REVOKED_BY_OWNER', 'SESSION_PREFERENCE_UPDATED',
  'PASSWORD_CHANGED', 'MEMBER_PASSWORD_RESET', 'PASSWORD_RECOVERY_REQUESTED', 'PASSWORD_RECOVERY_COMPLETED',
  'MEMBER_LOGIN_IDENTITY_CHANGED',
  'ACCESS_BLOCKED_BY_SCHEDULE',
  'OWNERSHIP_TRANSFERRED',
  /*
   * Reutilización de token y repetición de prueba DPoP son indicios de robo de
   * credenciales, no ruido: el navegador legítimo nunca los produce.
   */
  'DPOP_REPLAY_DETECTED', 'REFRESH_TOKEN_REUSE_DETECTED',
  // Accesos a datos sensibles: quién miró o descargó qué.
  'CLIENT_DOCUMENTS_VIEWED', 'CLIENT_DOCUMENT_DOWNLOADED',
  'EMPLOYEE_DOCUMENT_DOWNLOADED', 'GUARANTEE_DOCUMENT_DOWNLOADED',
  'LOAN_DOCUMENT_DOWNLOADED', 'LOAN_CONTRACT_DOWNLOADED',
  'LOAN_SIGNED_COPY_DOWNLOADED', 'LOAN_WORKOUT_DOCUMENT_DOWNLOADED',
  'PAYSLIP_DOWNLOADED', 'CASH_EVIDENCE_VIEWED',
  'GEOLOCATION_RECORDS_VIEWED', 'DATA_EXPORTED', 'REPORT_EXPORTED',
  'LOAN_AMORTIZATION_EXPORTED', 'FISCAL_REPORT_EXPORTED',
  'EXTERNAL_INTEREST_PREPARATION_DOWNLOADED', 'EXTERNAL_INTEREST_CASH_RECEIPT_DOWNLOADED'
]);

/*
 * Configuración de la empresa: usuarios, roles, catálogos, límites y
 * políticas. Responde «quién cambió las reglas», que es una pregunta distinta
 * de «quién movió dinero».
 */
const ADMIN_ACTIONS = new Set([
  'COMMERCIAL_NUMBERING_FORMAT_UPDATED',
  'ORGANIZATION_REGISTERED', 'ORGANIZATION_SETTINGS_UPDATED',
  'MEMBER_ADDED', 'MEMBER_UPDATED', 'PROFILE_UPDATED',
  'USER_BRANCH_ASSIGNMENTS_CHANGED',
  'MAIN_BRANCH_CHANGED', 'BRANCH_CREATED', 'BRANCH_UPDATED',
  'EMAIL_SETTINGS_UPDATED', 'EMAIL_SETTINGS_TESTED',
  'NOTIFICATION_SETTING_UPDATED', 'NOTIFICATION_PREFERENCE_UPDATED',
  'GEOLOCATION_SETTINGS_UPDATED',
  'LOAN_PRODUCT_CREATED', 'LOAN_PRODUCT_UPDATED', 'LOAN_PRODUCT_DEACTIVATED',
  'LOAN_CONTRACT_TEMPLATE_VERSIONED',
  'CASH_SETTINGS_UPDATED', 'CASH_CONFIGURATION_UPDATED',
  'CASH_PAYMENT_METHOD_UPDATED', 'CASH_REGISTER_CREATED',
  'CASH_REGISTER_UPDATED', 'CASH_CUSTODY_POLICY_UPDATED',
  'CASH_LIMIT_POLICY_SAVED', 'CASH_LIMIT_POLICY_RETIRED',
  'CASH_DIFFERENCE_TOLERANCE_SAVED', 'CASH_CASHIER_SEQUENCE_UPDATED', 'CASH_CASHIER_CODE_UPDATED',
  'ACCOUNT_PRODUCT_CREATED', 'ACCOUNT_PRODUCT_VERSION_PUBLISHED', 'ACCOUNT_PRODUCT_STATUS_CHANGED',
  'ACCOUNT_ENABLEMENT_DOCUMENT_ADDED', 'ACCOUNT_ENABLEMENT_DOCUMENT_READ',
  'FINANCIAL_OPERATOR_NAME_UPDATED',
  'ACCOUNT_INSTITUTION_LINK_REQUESTED', 'ACCOUNT_INSTITUTION_LINK_WITHDRAWN', 'ACCOUNT_INSTITUTION_LINK_REVOKED',
  'ACCOUNT_TYPE_DECLARATION_DRAFT', 'ACCOUNT_TYPE_DECLARATION_ENABLED', 'ACCOUNT_TYPE_DECLARATION_SUSPENDED',
  'ACCOUNT_TERMINOLOGY_UPDATED',
  'EXTERNAL_INTEREST_RULE_PROPOSED', 'EXTERNAL_INTEREST_RULE_DECIDED',
  'CONFLICT_DECLARATION_SUBMITTED', 'CONFLICT_DECLARATION_REVIEWED', 'IDENTITY_LINK_CREATED', 'IDENTITY_LINK_RESOLVED',
  'PLATFORM_ACCOUNT_AUTHORIZATION_IMPORTED',
  'PLATFORM_ACCOUNT_INSTITUTION_LINK_APPROVED', 'PLATFORM_ACCOUNT_INSTITUTION_LINK_REJECTED', 'PLATFORM_ACCOUNT_INSTITUTION_LINK_REVOKED',
  'ACCOUNTING_ACCOUNT_CREATED', 'ACCOUNTING_ACCOUNT_UPDATED', 'ACCOUNTING_ACCOUNT_DELETED',
  'ACCOUNTING_INITIALIZED', 'ACCOUNTING_SETTINGS_UPDATED',
  'ACCOUNTING_MAPPING_SAVED', 'ACCOUNTING_ROLE_SAVED',
  'ACCOUNTING_LOAN_POLICY_PUBLISHED', 'ACCOUNTING_CREDIT_LOSS_POLICY_PUBLISHED',
  'ACCOUNTING_REPORT_LINE_SAVED', 'ACCOUNTING_REPORT_MAPPING_SAVED', 'ACCOUNTING_REPORT_MAPPING_DELETED',
  'ACCOUNTING_CASH_FLOW_RULE_SAVED', 'ACCOUNTING_CASH_FLOW_RULE_DELETED', 'ACCOUNTING_CASH_EQUIVALENT_SAVED',
  'ACCOUNTING_CASH_EQUIVALENT_DELETED', 'ACCOUNTING_YEAR_END_SETTINGS_SAVED', 'ACCOUNTING_RETENTION_POLICY_SAVED',
  'FISCAL_TAX_PROFILE_PUBLISHED', 'FISCAL_TAX_CODE_PUBLISHED', 'FISCAL_CHARGE_RULE_PUBLISHED',
  'FISCAL_TAX_ACCOUNT_MAPPED', 'FISCAL_TAX_ACCOUNT_UNMAPPED', 'FISCAL_SEQUENCE_AUTHORIZED',
  'FISCAL_SEQUENCE_CLOSED', 'FISCAL_IR2_LINE_CREATED', 'FISCAL_IR2_LINE_DELETED',
  'FISCAL_IR2_ACCOUNT_MAPPED', 'FISCAL_IR2_ACCOUNT_UNMAPPED', 'FISCAL_NONDEDUCTIBLE_RULE_PUBLISHED',
  'PAYROLL_CONCEPT_CREATED', 'PAYROLL_CONCEPT_UPDATED',
  'PAYROLL_PRESET_APPLIED',
  'PORTFOLIO_SEGMENT_CREATED', 'PORTFOLIO_SEGMENT_UPDATED',
  'PORTFOLIO_TARGET_CREATED', 'PORTFOLIO_TARGET_UPDATED',
  'PORTFOLIO_AGING_BUCKETS_UPDATED',
  'MFA_POLICY_UPDATED',
  'BILLING_PAYMENT_METHOD_ADDED', 'BILLING_PAYMENT_METHOD_REMOVED',
  'BILLING_PAYMENT_METHOD_DEFAULTED', 'BILLING_AUTO_RENEW_ENABLED',
  'BILLING_SUBSCRIPTION_STARTED', 'BILLING_PLAN_CANCELLED',
  'BILLING_PLAN_RESUMED', 'BILLING_CARD_REGISTRATION_STARTED',
  'BILLING_CARD_REGISTRATION_FAILED',
  'BILLING_CARD_VERIFICATION_NOT_REVERSED',
  'SUBSCRIPTION_PURCHASE_STARTED'
]);

/*
 * Ruido de plataforma. Son necesarios para soporte e investigación, pero no
 * describen una decisión de nadie: en esta base son 364 renovaciones de sesión
 * frente a 66 eventos con contenido, y sepultaban todo lo demás.
 */
const SYSTEM_ACTIONS = new Set([
  'SESSION_REFRESHED',
  /*
   * El rechazo de prueba DPoP corriente es el saludo de nonce del propio
   * protocolo, no un ataque. El ataque de verdad se registra aparte, como
   * DPOP_REPLAY_DETECTED, y ese sí va a seguridad.
   */
  'DPOP_PROOF_REJECTED',
  'BACKGROUND_JOB_CANCELED',
  'PORTFOLIO_ASSIGNMENT_QUEUED', 'PORTFOLIO_ASSIGNMENT_COMPLETED',
  'PORTFOLIO_ASSIGNMENT_FAILED',
  'PORTFOLIO_AGING_SNAPSHOT_CREATED', 'PORTFOLIO_RATE_SNAPSHOT_CREATED',
  'COLLECTION_GOAL_PROGRESS_REFRESHED',
  'OPERATIONAL_ALERT_RESOLVED',
  'ON_PREMISES_INITIALIZED', 'TENANT_SETUP_COMPLETED',
  'USER_BRANCH_AUTO_ASSIGNED',
  'MOBILE_PUSH_DEVICE_REGISTERED', 'MOBILE_PUSH_DEVICE_UNREGISTERED',
  'SUBSCRIPTION_PURCHASE_REPLAYED',
  'GEOLOCATION_RETENTION_PURGED',
  'RECONCILIATION_DETECTION_RUN'
]);

/*
 * Prefijos que resuelven las familias completas. Se consultan después de las
 * listas explícitas, de modo que una excepción siempre gana: `MFA_*` es
 * seguridad salvo `MFA_POLICY_UPDATED`, que es configuración.
 */
const SECURITY_PREFIXES = [
  'MFA_', 'ROLE_', 'ACCESS_SCHEDULE_', 'MEMBER_SCHEDULE_',
  'MEMBER_ACCESS_SCHEDULE_', 'DEFAULT_ACCESS_SCHEDULE_'
];

/**
 * La sección de un evento.
 *
 * Todo lo que no encaje en seguridad, administración ni plataforma es
 * auditoría interna: préstamos, pagos, caja, contabilidad, cobranza y
 * clientes. Es el caso mayoritario y el que no conviene tener que enumerar,
 * porque un evento financiero nuevo sin clasificar debe aparecer en la
 * revisión financiera, no desaparecer de ella.
 */
export function auditSectionOf(action: string): Exclude<AuditSection, ''> {
  if (SECURITY_ACTIONS.has(action)) return 'SECURITY';
  if (ADMIN_ACTIONS.has(action)) return 'ADMIN';
  if (SYSTEM_ACTIONS.has(action)) return 'SYSTEM';
  if (SECURITY_PREFIXES.some((prefix) => action.startsWith(prefix))) {
    return 'SECURITY';
  }
  return 'INTERNAL';
}

/** Secciones que puede ver quien tiene estos permisos. */
export function visibleAuditSections(
  permissions: readonly string[]
): Exclude<AuditSection, ''>[] {
  const concede = (permission: string) =>
    permissions.includes('*') || permissions.includes(permission);
  return AUDIT_SECTIONS.filter(
    (section) => concede(AUDIT_SECTION_PERMISSION[section])
  );
}

function listaSql(acciones: Iterable<string>): string {
  return [...acciones].map((accion) => `'${accion}'`).join(', ');
}

/**
 * El mismo reparto, en SQL.
 *
 * Se genera desde las mismas listas en vez de escribirse a mano: una sección
 * que en TypeScript incluya una acción y en SQL no haría que la tarjeta
 * contara un evento que el listado nunca enseña.
 */
export function auditSectionExpressionSql(alias = 'a'): string {
  return `CASE
    WHEN ${alias}.action IN (${listaSql(SECURITY_ACTIONS)}) THEN 'SECURITY'
    WHEN ${alias}.action IN (${listaSql(ADMIN_ACTIONS)}) THEN 'ADMIN'
    WHEN ${alias}.action IN (${listaSql(SYSTEM_ACTIONS)}) THEN 'SYSTEM'
    WHEN ${SECURITY_PREFIXES
      .map((prefix) => `${alias}.action LIKE '${prefix}%'`)
      .join(' OR ')} THEN 'SECURITY'
    ELSE 'INTERNAL'
  END`;
}

/**
 * Quién es el sujeto del evento, en cristiano.
 *
 * El registro guarda un `entity_id`: un UUID. En la pantalla eso se leía como
 * «préstamo desembolsado sobre préstamo», sin decir cuál, que es justo lo
 * primero que pregunta quien audita. Aquí se resuelve el identificador contra
 * su tabla para devolver la referencia con la que esa cosa se conoce —el
 * número del préstamo, el recibo, el nombre del cliente— y a quién pertenece.
 *
 * Va en SQL y no en el registro porque el nombre de un cliente puede cambiar
 * después del evento: guardarlo congelaría un dato que la auditoría quiere
 * poder seguir. El identificador original no se toca.
 */
export function auditSubjectSql(alias = 'a'): string {
  return `CASE ${alias}.entity_type
    WHEN 'loan' THEN (
      SELECT jsonb_build_object(
        'reference', prestamo.loan_number,
        'holder', ${clientNameSql('cliente')})
        FROM loans prestamo
        LEFT JOIN clients cliente
          ON cliente.tenant_id = prestamo.tenant_id
         AND cliente.id = prestamo.client_id
       WHERE prestamo.tenant_id = ${alias}.tenant_id
         AND prestamo.id = ${alias}.entity_id)
    WHEN 'client' THEN (
      SELECT jsonb_build_object(
        'reference', ${clientNameSql('cliente')},
        'holder', cliente.document_number)
        FROM clients cliente
       WHERE cliente.tenant_id = ${alias}.tenant_id
         AND cliente.id = ${alias}.entity_id)
    WHEN 'payment' THEN (
      SELECT jsonb_build_object(
        'reference', pago.receipt_number,
        'holder', prestamo.loan_number)
        FROM payments pago
        LEFT JOIN loans prestamo
          ON prestamo.tenant_id = pago.tenant_id AND prestamo.id = pago.loan_id
       WHERE pago.tenant_id = ${alias}.tenant_id
         AND pago.id = ${alias}.entity_id)
    WHEN 'user' THEN (
      SELECT jsonb_build_object('reference', persona.name, 'holder', persona.email)
        FROM users persona WHERE persona.id = ${alias}.entity_id)
    WHEN 'membership' THEN (
      SELECT jsonb_build_object('reference', persona.name, 'holder', persona.email)
        FROM memberships acceso
        JOIN users persona ON persona.id = acceso.user_id
       WHERE acceso.tenant_id = ${alias}.tenant_id
         AND acceso.id = ${alias}.entity_id)
    WHEN 'role' THEN (
      SELECT jsonb_build_object('reference', rol.name, 'holder', NULL)
        FROM roles rol
       WHERE rol.tenant_id = ${alias}.tenant_id AND rol.id = ${alias}.entity_id)
    WHEN 'branch' THEN (
      SELECT jsonb_build_object('reference', sucursal.name, 'holder', NULL)
        FROM branches sucursal
       WHERE sucursal.tenant_id = ${alias}.tenant_id
         AND sucursal.id = ${alias}.entity_id)
    WHEN 'loan_product' THEN (
      SELECT jsonb_build_object('reference', producto.name, 'holder', NULL)
        FROM loan_products producto
       WHERE producto.tenant_id = ${alias}.tenant_id
         AND producto.id = ${alias}.entity_id)
    WHEN 'accounting-entry' THEN (
      /*
       * La descripción del asiento lleva dentro el identificador del préstamo
       * —«Desembolso del préstamo 33a8f11a-…»—, que en pantalla no dice nada.
       * Se extrae ese identificador y se resuelve contra la tabla de préstamos, que está
       * indexado; buscar el préstamo recorriendo la tabla costaría un barrido
       * por cada fila del listado.
       */
      SELECT jsonb_build_object(
        'reference', asiento.operation_type,
        'holder', (
          SELECT prestamo.loan_number FROM loans prestamo
           WHERE prestamo.tenant_id = asiento.tenant_id
             AND prestamo.id = substring(
               asiento.description
               from '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
             )::uuid))
        FROM accounting_journal_entries asiento
       WHERE asiento.tenant_id = ${alias}.tenant_id
         AND asiento.id = ${alias}.entity_id)
    WHEN 'employee' THEN (
      SELECT jsonb_build_object(
        'reference', btrim(empleado.first_name || ' ' || empleado.last_name),
        'holder', NULL)
        FROM employees empleado
       WHERE empleado.tenant_id = ${alias}.tenant_id
         AND empleado.id = ${alias}.entity_id)
    WHEN 'organization' THEN (
      SELECT jsonb_build_object('reference', empresa.name, 'holder', NULL)
        FROM organizations empresa WHERE empresa.id = ${alias}.entity_id)
    ELSE NULL
  END`;
}

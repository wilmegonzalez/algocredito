const STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Activo',
  INACTIVE: 'Inactivo',
  DRAFT: 'Borrador',
  PENDING: 'Pendiente',
  PENDING_APPROVAL: 'Pendiente de aprobación',
  APPROVED: 'Aprobado',
  APPROVED_PENDING_DOCUMENTS: 'Aprobado, pendiente de documentos',
  READY_FOR_DISBURSEMENT: 'Listo para desembolso',
  READY_TO_APPLY: 'Listo para aplicar',
  APPLIED: 'Aplicado',
  DISBURSED: 'Desembolsado',
  PAID: 'Pagado',
  PARTIAL: 'Pago parcial',
  OVERDUE: 'Vencido',
  DEFAULTED: 'En mora',
  REJECTED: 'Rechazado',
  RETURNED_FOR_CORRECTION: 'Devuelto para corrección',
  CANCELED: 'Cancelado',
  CANCELLED: 'Cancelado',
  CONFIRMED: 'Confirmado',
  VOIDED: 'Anulado',
  REVERSED: 'Revertido',
  ARCHIVED: 'Archivado',
  ANONYMIZED: 'Anonimizado',
  VALIDATED: 'Validado',
  EXPIRED: 'Vencido',
  REVOKED: 'Revocado',
  OPEN: 'Abierta',
  SUBMITTED: 'Enviada a revisión',
  UNDER_REVIEW: 'En revisión',
  REOPENED: 'Reabierta',
  CLOSED: 'Cerrada',
  CLOSED_DIRECT: 'Cerrada directamente por el propietario',
  TRIALING: 'Prueba activa',
  PAST_DUE: 'Pago pendiente',
  SUCCESS: 'Exitoso',
  DENIED: 'Denegado',
  // Contabilidad
  POSTED: 'Vigente',
  HISTORICAL: 'Histórico',
  // Caja: diferencias de arqueo y custodia
  SHORTAGE: 'Faltante',
  SURPLUS: 'Sobrante',
  ENABLED: 'Habilitado',
  DISABLED: 'Deshabilitado',
  // Trabajos en segundo plano del centro operativo
  QUEUED: 'En cola',
  RUNNING: 'En ejecución',
  COMPLETED: 'Completado',
  FAILED: 'Fallido'
};

const GENERAL_CODE_LABELS: Record<string, string> = {
  DOP: 'DOP',
  USD: 'USD',
  WEB: 'Web',
  MOBILE: 'Móvil',
  API: 'API',
  FRENCH_AMORTIZATION: 'Amortización francesa',
  LOAN_DISBURSEMENT: 'Desembolso de préstamo',
  LOAN_PAYMENT: 'Cobro de préstamo',
  CASH_INFLOW: 'Entrada de efectivo',
  CASH_OUTFLOW: 'Salida de efectivo',
  CASH_TRANSFER: 'Traslado de efectivo',
  BANK_DEPOSIT: 'Depósito bancario',
  BANK_WITHDRAWAL: 'Retiro bancario',
  CASHIER_FUNDING: 'Fondeo de cajero',
  CASHIER_CLOSURE: 'Cierre de cajero',
  CASHIER_FUND_RETURN: 'Devolución de fondos del cajero',
  OFFICER_FUNDING: 'Fondeo de oficial',
  OFFICER_FUND_RETURN: 'Devolución de fondos del oficial',
  VAULT_FUNDING: 'Fondeo de bóveda',
  VAULT_WITHDRAWAL: 'Retiro de bóveda',
  VAULT_CLOSURE: 'Cierre de bóveda',
  FLAT_INTEREST: 'Interés fijo',
  DEBIT: 'Débito',
  CREDIT: 'Crédito',
  BILL: 'Billete',
  COIN: 'Moneda',
  CHECKPOINT: 'Constancia',
  ENTRY: 'Asiento',
  CEDULA: 'Cédula',
  PASSPORT: 'Pasaporte',
  CALL: 'Llamada',
  VISIT: 'Visita',
  COMMENT: 'Comentario',
  MESSAGE: 'Mensaje',
  OTHER: 'Otro',
  RESTRUCTURING: 'Reestructuración',
  REFINANCING: 'Refinanciamiento',
  IDENTITY_OR_OWNERSHIP: 'Identidad o propiedad'
};

const FREQUENCY_LABELS: Record<string, string> = {
  DAILY: 'Diaria',
  WEEKLY: 'Semanal',
  BIWEEKLY: 'Quincenal',
  MONTHLY: 'Mensual',
  QUARTERLY: 'Trimestral',
  ANNUAL: 'Anual'
};

const PAYMENT_TYPE_LABELS: Record<string, string> = {
  INSTALLMENT: 'Pago de cuota',
  INSTALLMENT_REGULAR: 'Pago de cuota regular',
  INSTALLMENT_PARTIAL: 'Pago parcial de cuota',
  INSTALLMENT_OVERDUE: 'Pago de cuota vencida',
  PRINCIPAL: 'Abono a capital',
  PRINCIPAL_PREPAYMENT: 'Abono anticipado a capital',
  PAYOFF: 'Pago total o liquidación'
};

const REQUIREMENT_LABELS: Record<string, string> = {
  PRODUCT_GUARANTEES: 'Garantías requeridas por el producto',
  PRODUCT_DOCUMENTS: 'Documentos requeridos por el producto',
  IDENTITY_DOCUMENT: 'Documento de identidad',
  CLIENT_IDENTITY_DOCUMENT: 'Documento de identidad del cliente',
  SIGNED_CONTRACT: 'Contrato firmado',
  SIGNED_CONTRACT_COPY: 'Copia del contrato firmado',
  REQUIRED_GUARANTEES: 'Garantías obligatorias',
  REQUIRED_DOCUMENTS: 'Documentos obligatorios',
  LOAN_APPROVAL: 'Aprobación del préstamo',
  CLIENT_APPROVAL: 'Aprobación del cliente',
  PRODUCT: 'Producto de préstamo',
  CUSTOMER: 'Cliente'
};

const ENTITY_LABELS: Record<string, string> = {
  organization: 'Empresa',
  user: 'Usuario',
  membership: 'Acceso de usuario',
  role: 'Rol',
  client: 'Cliente',
  customer: 'Cliente',
  loan: 'Préstamo',
  loan_contract: 'Contrato',
  loan_document: 'Documento del préstamo',
  payment: 'Pago',
  receipt: 'Recibo',
  auth_session: 'Sesión',
  access_schedule: 'Horario de acceso',
  access_schedule_exception: 'Excepción de horario',
  notification: 'Notificación',
  loan_product: 'Producto de préstamo',
  guarantor: 'Garante',
  collateral: 'Garantía',
  collection: 'Gestión de cobranza',
  workout: 'Reestructuración',
  geolocation: 'Ubicación geográfica',
  'cash-session': 'Jornada de caja',
  'cash-settings': 'Configuración de caja',
  'cash-register': 'Caja',
  'cash-movement': 'Movimiento de caja',
  'accounting-account': 'Cuenta contable',
  'accounting-entry': 'Asiento contable',
  'accounting-export-batch': 'Exportación contable',
  'accounting-mapping': 'Regla de contabilización',
  'accounting-period': 'Período contable',
  'accounting-unmapped-operation': 'Operación sin contabilizar',
  'agenda-task': 'Tarea de agenda',
  'background-job': 'Proceso en segundo plano',
  billing_card_registration: 'Registro de tarjeta',
  billing_invoice: 'Factura de suscripción',
  billing_payment_method: 'Tarjeta guardada',
  branch: 'Sucursal',
  'cash-branch-vault': 'Bóveda de sucursal',
  'cash-cashier-sequence': 'Secuencia de cajeros',
  'cash-custody-policy': 'Política de custodia',
  'cash-difference': 'Diferencia de caja',
  'cash-difference-tolerance': 'Tolerancia de diferencias',
  'cash-evidence': 'Evidencia de caja',
  'cash-fund-delivery': 'Entrega de fondos',
  'cash-limit-exception': 'Excepción de límite',
  'cash-limit-policy': 'Política de límites',
  'cash-officer-assignment': 'Asignación de oficial de caja',
  'cash-officer-custody': 'Custodia de oficial',
  'cash-payment-method': 'Método de cobro',
  'cash-register-assignment': 'Asignación de caja',
  'cash-transfer': 'Traslado de efectivo',
  'cash-vault': 'Bóveda',
  client_document: 'Documento del cliente',
  collection_goal: 'Meta de cobro',
  employee: 'Empleado',
  employee_advance: 'Adelanto de sueldo',
  employee_document: 'Documento del empleado',
  export: 'Exportación',
  guarantee_document: 'Documento de garantía',
  loan_contract_template: 'Plantilla de contrato',
  loan_supporting_document: 'Documento de respaldo',
  'operational-alert': 'Alerta operativa',
  'operational-day': 'Día operativo',
  payroll_concept: 'Concepto de nómina',
  payroll_item: 'Línea de nómina',
  payroll_period: 'Período de nómina',
  'portfolio-transfer': 'Traspaso de cartera',
  portfolio_aging_snapshot: 'Corte de cartera vencida',
  portfolio_assignment_job: 'Reasignación de cartera',
  portfolio_rate_snapshot: 'Corte de tasas',
  portfolio_segment: 'Segmento de cartera',
  portfolio_target: 'Objetivo de cartera',
  reconciliation: 'Conciliación',
  'reconciliation-finding': 'Hallazgo de conciliación',
  subscription: 'Suscripción',
  subscription_purchase_event: 'Evento de compra',
  subscription_purchase_intent: 'Intento de compra',
  'tenant-email-settings': 'Configuración de correo'
};

const AUDIT_ACTION_LABELS: Record<string, string> = {
  ORGANIZATION_REGISTERED: 'Empresa registrada',
  ORGANIZATION_SETTINGS_UPDATED: 'Configuración de empresa modificada',
  ORGANIZATION_SWITCHED: 'Empresa activa cambiada',
  LOGIN_SUCCESS: 'Inicio de sesión',
  LOGIN_FAILED: 'Intento de acceso fallido',
  LOGOUT: 'Cierre de sesión',
  SESSION_CREATED: 'Sesión iniciada',
  SESSION_REFRESHED: 'Sesión renovada',
  SESSION_REVOKED: 'Sesión cerrada',
  OTHER_SESSIONS_REVOKED: 'Otras sesiones cerradas',
  ACCESS_BLOCKED_BY_SCHEDULE: 'Acceso bloqueado por horario',
  PASSWORD_CHANGED: 'Contraseña modificada',
  PROFILE_UPDATED: 'Perfil modificado',
  SESSION_PREFERENCE_UPDATED: 'Duración de sesión modificada',
  MFA_ENABLED: 'MFA activado',
  MFA_DISABLED: 'MFA desactivado',
  MFA_RESET: 'MFA restablecido',
  MFA_RECOVERY_CODE_USED: 'Código de recuperación utilizado',
  MFA_VERIFICATION_FAILED: 'Validación MFA fallida',
  CLIENT_CREATED: 'Cliente creado',
  CLIENT_UPDATED: 'Cliente modificado',
  CLIENT_SUBMITTED_FOR_APPROVAL: 'Cliente enviado a aprobación',
  CLIENT_AUTO_APPROVED: 'Cliente aprobado automáticamente',
  CLIENT_APPROVED: 'Cliente aprobado',
  CLIENT_REJECTED: 'Cliente rechazado',
  CLIENT_RETURNED_FOR_CORRECTION: 'Cliente devuelto para corrección',
  CLIENT_RESUBMITTED: 'Cliente reenviado a aprobación',
  CLIENT_ASSIGNMENT_UPDATED: 'Asignación de cliente modificada',
  CLIENT_ARCHIVED: 'Cliente archivado',
  CLIENT_RESTORED: 'Cliente restaurado',
  CLIENT_ANONYMIZED: 'Cliente anonimizado',
  CLIENT_DELETED: 'Cliente eliminado',
  LOAN_CREATED: 'Préstamo creado',
  LOAN_UPDATED: 'Préstamo modificado',
  LOAN_SUBMITTED_FOR_APPROVAL: 'Préstamo enviado a aprobación',
  LOAN_APPROVED: 'Préstamo aprobado',
  LOAN_REJECTED: 'Préstamo rechazado',
  LOAN_DISBURSED: 'Préstamo desembolsado',
  LOAN_RESTRUCTURED: 'Préstamo reestructurado',
  LOAN_REFINANCED: 'Préstamo refinanciado',
  PAYMENT_RECEIVED: 'Pago recibido',
  PAYMENT_REVERSED: 'Pago revertido',
  PAYMENT_VOIDED: 'Pago anulado',
  PRINCIPAL_PREPAYMENT: 'Abono a capital registrado',
  DOCUMENT_UPLOADED: 'Documento cargado',
  DOCUMENT_REPLACED: 'Documento reemplazado',
  DOCUMENT_DOWNLOADED: 'Documento descargado',
  DOCUMENT_VIEWED: 'Documento consultado',
  DOCUMENT_ARCHIVED: 'Documento archivado',
  CONTRACT_GENERATED: 'Contrato generado',
  CONTRACT_SIGNED: 'Firma de contrato registrada',
  CONTRACT_ARCHIVED: 'Contrato archivado',
  LOAN_CONTRACT_SIGNED: 'Firma de contrato registrada',
  LOAN_CONTRACT_REJECTED: 'Firma de contrato rechazada',
  LOAN_CONTRACT_SIGNATURE_DUE_SET: 'Plazo de firma del contrato',
  LOAN_DOCUMENT_SIGNATURE_REJECTED: 'Firma de documento rechazada',
  ROLE_CREATED: 'Rol creado',
  ROLE_UPDATED: 'Rol modificado',
  ROLE_DELETED: 'Rol eliminado',
  MEMBER_ADDED: 'Usuario agregado',
  MEMBER_UPDATED: 'Acceso de usuario modificado',
  MEMBER_PASSWORD_RESET: 'Contraseña de usuario restablecida',
  OWNERSHIP_TRANSFERRED: 'Propiedad transferida',
  ACCESS_SCHEDULE_CREATED: 'Horario de acceso creado',
  ACCESS_SCHEDULE_UPDATED: 'Horario de acceso modificado',
  ACCESS_SCHEDULE_DEACTIVATED: 'Horario de acceso desactivado',
  ACCESS_SCHEDULE_ACTIVATED: 'Horario de acceso reactivado',
  DEFAULT_ACCESS_SCHEDULE_CHANGED: 'Horario predeterminado modificado',
  MEMBER_ACCESS_SCHEDULE_CHANGED: 'Horario de usuario modificado',
  MEMBER_SCHEDULE_BYPASS_CHANGED: 'Excepción permanente de horario modificada',
  MEMBER_SCHEDULE_EXCEPTION_CREATED: 'Excepción temporal de horario creada',
  MEMBER_SCHEDULE_EXCEPTION_UPDATED: 'Excepción temporal de horario modificada',
  MEMBER_SCHEDULE_EXCEPTION_DEACTIVATED: 'Excepción temporal de horario desactivada',
  NOTIFICATION_SETTINGS_UPDATED: 'Configuración de notificaciones modificada',
  NOTIFICATION_READ: 'Notificación marcada como leída',
  GEOLOCATION_CAPTURED: 'Ubicación registrada',
  GEOLOCATION_CORRECTED: 'Ubicación corregida',
  GEOLOCATION_REVIEWED: 'Ubicación revisada',
  GEOLOCATION_SETTINGS_UPDATED: 'Configuración de geolocalización modificada',
  GEOLOCATION_RECORDS_VIEWED: 'Ubicaciones consultadas',
  GEOLOCATION_RETENTION_PURGED: 'Ubicaciones vencidas eliminadas',
  CASH_SESSION_OPENED: 'Jornada de caja abierta',
  CASH_SESSION_SUBMITTED: 'Cierre enviado a revisión',
  CASH_SESSION_UNDER_REVIEW: 'Cierre de caja en revisión',
  CASH_SESSION_APPROVED: 'Cierre de caja aprobado',
  CASH_SESSION_REJECTED: 'Cierre de caja rechazado',
  CASH_SESSION_CLOSED: 'Jornada de caja cerrada',
  CASH_SESSION_OWNER_DIRECT_CLOSED: 'Jornada cerrada directamente por el propietario',
  CASH_SESSION_REOPENED: 'Jornada de caja reabierta',
  CASH_MOVEMENT_POSTED: 'Movimiento de caja registrado',
  CASH_MOVEMENT_REVERSED: 'Movimiento de caja revertido',
  /*
   * El resto del catálogo, en español.
   *
   * Lo que no está en este mapa cae en `humanizeTechnicalCode`, que solo
   * separa palabras: «Préstamo late fee waived», «Dpop proof rejected»,
   * «Accounting entry posted». Eso es lo que la auditoría enseñaba, y en una
   * pantalla que existe para dar cuentas no basta con que se intuya.
   */
  ACCOUNTING_ACCOUNT_CREATED: 'Cuenta contable creada',
  ACCOUNTING_ACCOUNT_UPDATED: 'Cuenta contable modificada',
  ACCOUNTING_ACCOUNT_DELETED: 'Cuenta contable eliminada',
  ACCOUNTING_INITIALIZED: 'Contabilidad inicializada',
  ACCOUNTING_SETTINGS_UPDATED: 'Configuración contable modificada',
  ACCOUNTING_CHECKPOINT_RECORDED: 'Constancia contable registrada',
  ACCOUNTING_ENTRY_POSTED: 'Asiento contable registrado',
  ACCOUNTING_ENTRY_REVERSED: 'Asiento contable revertido',
  ACCOUNTING_EVENT_CANCELED: 'Hecho contable anulado antes de asentarse',
  ACCOUNTING_EVENT_NO_GL_EFFECT: 'Hecho contable sin efecto en el mayor',
  ACCOUNTING_EXPORT_CREATED: 'Exportación contable generada',
  ACCOUNTING_MAPPING_SAVED: 'Regla de contabilización guardada',
  ACCOUNTING_ROLE_SAVED: 'Cuenta de rol contable asignada',
  ACCOUNTING_OPERATION_UNMAPPED: 'Operación sin regla contable',
  ACCOUNTING_PERIOD_CLOSED: 'Período contable cerrado',
  ACCOUNTING_PERIOD_CLOSE_BLOCKED: 'Cierre de período contable bloqueado',
  ACCOUNTING_PERIOD_REOPENED: 'Período contable reabierto',
  ACCOUNTING_UNMAPPED_RESOLVED: 'Operación sin regla resuelta',
  ACCOUNTING_MANUAL_ENTRY_DRAFTED: 'Asiento manual preparado',
  ACCOUNTING_MANUAL_ENTRY_UPDATED: 'Asiento manual modificado',
  ACCOUNTING_MANUAL_ENTRY_CANCELED: 'Asiento manual anulado',
  ACCOUNTING_MANUAL_ENTRY_POSTED: 'Asiento manual asentado',
  ACCOUNTING_PERIOD_SOFT_CLOSED: 'Período contable cerrado en blando',
  ACCOUNTING_PERIOD_SOFT_REOPENED: 'Cierre blando de período deshecho',
  ACCOUNTING_LOAN_POLICY_PUBLISHED: 'Política contable de cartera publicada',
  ACCOUNTING_CREDIT_LOSS_POLICY_PUBLISHED: 'Política de provisión publicada',
  ACCOUNTING_ACCRUAL_RUN: 'Devengo de cartera ejecutado',
  ACCOUNTING_PROVISION_RUN: 'Provisión de cartera ejecutada',
  LOAN_CHARGE_OFF_REQUESTED: 'Castigo de préstamo solicitado',
  LOAN_CHARGE_OFF_APPLIED: 'Castigo de préstamo aplicado',
  LOAN_CHARGE_OFF_REJECTED: 'Castigo de préstamo rechazado',
  AGENDA_TASK_COMPLETED: 'Tarea de agenda completada',
  AGENDA_TASK_CREATED: 'Tarea de agenda creada',
  AGENDA_TASK_RESCHEDULED: 'Tarea de agenda reprogramada',
  AGENDA_TASK_UPDATED: 'Tarea de agenda modificada',
  BACKGROUND_JOB_CANCELED: 'Proceso en segundo plano cancelado',
  BILLING_AUTO_RENEW_ENABLED: 'Renovación automática activada',
  BILLING_CARD_REGISTRATION_FAILED: 'Registro de tarjeta fallido',
  BILLING_CARD_REGISTRATION_STARTED: 'Registro de tarjeta iniciado',
  BILLING_CARD_VERIFICATION_NOT_REVERSED: 'Verificación de tarjeta sin devolver',
  BILLING_PAYMENT_METHOD_ADDED: 'Tarjeta guardada',
  BILLING_PAYMENT_METHOD_DEFAULTED: 'Tarjeta principal cambiada',
  BILLING_PAYMENT_METHOD_REMOVED: 'Tarjeta eliminada',
  BILLING_PLAN_CANCELLED: 'Renovación del plan cancelada',
  BILLING_PLAN_RESUMED: 'Renovación del plan reactivada',
  BILLING_SUBSCRIPTION_STARTED: 'Plan contratado',
  BRANCH_CREATED: 'Sucursal creada',
  BRANCH_UPDATED: 'Sucursal modificada',
  BUSINESS_OFFICER_ASSIGNED: 'Oficial de negocio asignado',
  BUSINESS_OFFICER_BACKFILL_REVIEWED: 'Asignación histórica de oficiales revisada',
  BUSINESS_OFFICER_WITHDRAWN: 'Oficial de negocio retirado',
  CASH_CASHIER_ASSIGNED: 'Cajero asignado',
  CASHIER_NAMED: 'Cajero nombrado',
  OPERATIONAL_FUNCTION_CHANGED: 'Función operativa cambiada',
  CASH_CASHIER_DISABLED: 'Cajero deshabilitado',
  CASH_CASHIER_ENABLED: 'Cajero habilitado',
  CASH_CASHIER_SEQUENCE_UPDATED: 'Secuencia de cajeros modificada',
  CASH_CASHIER_TRANSFERRED: 'Cajero transferido de sucursal',
  CASH_CONFIGURATION_UPDATED: 'Configuración de caja modificada',
  CASH_CUSTODY_CLOSED: 'Custodia de efectivo cerrada',
  CASH_CUSTODY_OPENED: 'Custodia de efectivo abierta',
  CASH_CUSTODY_OWNER_DIRECT_CLOSED: 'Custodia cerrada directamente por el propietario',
  CASH_CUSTODY_POLICY_UPDATED: 'Política de custodia modificada',
  CASH_CUSTODY_REOPENED: 'Custodia de efectivo reabierta',
  CASH_CUSTODY_SUBMITTED: 'Custodia enviada a revisión',
  CASH_CUSTODY_UNDER_REVIEW: 'Custodia en revisión',
  CASH_DIFFERENCE_ADDITIONAL_APPROVED: 'Diferencia de caja con aprobación adicional',
  CASH_DIFFERENCE_CLOSED: 'Diferencia de caja cerrada',
  CASH_LEGACY_CASH_REGULARIZED: 'Efectivo histórico reconocido',
  CASH_DIFFERENCE_EXPLAINED: 'Diferencia de caja explicada',
  CASH_DIFFERENCE_JUSTIFIED: 'Diferencia de caja justificada',
  CASH_DIFFERENCE_OPENED: 'Diferencia de caja detectada',
  CASH_DIFFERENCE_OWNER_DIRECT_CLOSURE_PREPARED: 'Cierre directo de diferencia preparado',
  CASH_DIFFERENCE_RECURRENCE_ALERT: 'Diferencias de caja repetidas',
  CASH_DIFFERENCE_TOLERANCE_SAVED: 'Tolerancia de diferencias guardada',
  CASH_EVIDENCE_UPLOADED: 'Evidencia de caja cargada',
  CASH_EVIDENCE_VIEWED: 'Evidencia de caja consultada',
  CASH_FUND_DELIVERY_CANCELLED: 'Entrega de fondos cancelada',
  CASH_FUND_DELIVERY_CONFIRMED: 'Entrega de fondos confirmada',
  CASH_FUND_DELIVERY_REGISTERED: 'Entrega de fondos registrada',
  CASH_FUND_DELIVERY_REJECTED: 'Entrega de fondos rechazada',
  CASH_FUND_RETURN_REGISTERED: 'Devolución de fondos registrada',
  CASH_LIMIT_EXCEPTION_CANCELLED: 'Excepción de límite cancelada',
  CASH_LIMIT_EXCEPTION_CONSUMED: 'Excepción de límite utilizada',
  CASH_LIMIT_EXCEPTION_REQUESTED: 'Excepción de límite solicitada',
  CASH_LIMIT_POLICY_RETIRED: 'Política de límites retirada',
  CASH_LIMIT_POLICY_SAVED: 'Política de límites guardada',
  CASH_OFFICER_ASSIGNED: 'Oficial de caja asignado',
  CASH_OFFICER_DISABLED: 'Oficial de caja deshabilitado',
  CASH_OFFICER_ENABLED: 'Oficial de caja habilitado',
  CASH_OFFICER_TRANSFERRED: 'Oficial de caja transferido',
  CASH_PAYMENT_METHOD_UPDATED: 'Método de cobro de caja modificado',
  CASH_REGISTER_CREATED: 'Caja creada',
  CASH_REGISTER_UPDATED: 'Caja modificada',
  CASH_SETTINGS_UPDATED: 'Ajustes de caja modificados',
  CASH_TRANSFER_APPROVED: 'Traslado de efectivo aprobado',
  CASH_TRANSFER_CANCELLED: 'Traslado de efectivo cancelado',
  CASH_TRANSFER_DISPATCHED: 'Traslado de efectivo despachado',
  CASH_TRANSFER_RECEIPT_REJECTED: 'Recepción de traslado rechazada',
  CASH_TRANSFER_RECEIVED: 'Traslado de efectivo recibido',
  CASH_TRANSFER_RECONCILED: 'Traslado de efectivo conciliado',
  CASH_TRANSFER_REJECTED: 'Traslado de efectivo rechazado',
  CASH_TRANSFER_REQUESTED: 'Traslado de efectivo solicitado',
  CASH_TRANSFER_REVERSED: 'Traslado de efectivo revertido',
  CASH_TRANSFER_RETURNED: 'Traslado rechazado devuelto a su origen',
  CASH_VAULT_COUNTED: 'Bóveda contada',
  CASH_VAULT_DAY_OPENED: 'Día de bóveda abierto',
  CASH_VAULT_DAY_CLOSED: 'Día de bóveda cerrado',
  CASH_VAULT_FUNDED: 'Bóveda fondeada',
  CASH_VAULT_WITHDRAWAL: 'Retiro de bóveda',
  CLIENT_BRANCH_TRANSFERRED: 'Cliente transferido de sucursal',
  CLIENT_DOCUMENTS_VIEWED: 'Documentos del cliente consultados',
  CLIENT_DOCUMENT_DOWNLOADED: 'Documento del cliente descargado',
  CLIENT_DOCUMENT_REPLACED: 'Documento del cliente reemplazado',
  CLIENT_REOPENED: 'Cliente reabierto',
  COLLATERAL_CREATED: 'Garantía registrada',
  COLLECTION_ACTION_RECORDED: 'Gestión de cobranza registrada',
  COLLECTION_GOAL_ACTIVATED: 'Meta de cobro activada',
  COLLECTION_GOAL_CANCELED: 'Meta de cobro cancelada',
  COLLECTION_GOAL_CLOSED: 'Meta de cobro cerrada',
  COLLECTION_GOAL_CREATED: 'Meta de cobro creada',
  COLLECTION_GOAL_PROGRESS_REFRESHED: 'Avance de metas recalculado',
  COLLECTION_GOAL_UPDATED: 'Meta de cobro modificada',
  DATA_EXPORTED: 'Datos exportados',
  DPOP_PROOF_REJECTED: 'Prueba de sesión rechazada',
  DPOP_REPLAY_DETECTED: 'Prueba de sesión reutilizada',
  EMAIL_SETTINGS_TESTED: 'Envío de correo probado',
  EMAIL_SETTINGS_UPDATED: 'Configuración de correo modificada',
  EMPLOYEE_ADVANCE_GRANTED: 'Adelanto de sueldo otorgado',
  EMPLOYEE_CREATED: 'Empleado registrado',
  EMPLOYEE_DOCUMENT_ARCHIVED: 'Documento del empleado archivado',
  EMPLOYEE_DOCUMENT_DOWNLOADED: 'Documento del empleado descargado',
  EMPLOYEE_DOCUMENT_UPLOADED: 'Documento del empleado cargado',
  EMPLOYEE_REACTIVATED: 'Empleado reactivado',
  EMPLOYEE_SALARY_CHANGED: 'Sueldo de empleado modificado',
  EMPLOYEE_TERMINATED: 'Empleado dado de baja',
  EMPLOYEE_UPDATED: 'Empleado modificado',
  GUARANTEE_DOCUMENT_ARCHIVED: 'Documento de garantía archivado',
  GUARANTEE_DOCUMENT_DOWNLOADED: 'Documento de garantía descargado',
  GUARANTEE_DOCUMENT_UPLOADED: 'Documento de garantía cargado',
  GUARANTOR_CREATED: 'Garante registrado',
  LOAN_AMORTIZATION_EXPORTED: 'Tabla de amortización exportada',
  LOAN_APPROVAL_RECORDED: 'Aprobación de préstamo registrada',
  LOAN_AUTO_APPROVED: 'Préstamo aprobado automáticamente',
  LOAN_BRANCH_TRANSFERRED: 'Préstamo transferido de sucursal',
  LOAN_COLLATERAL_LINKED: 'Garantía vinculada al préstamo',
  LOAN_CONTRACT_ARCHIVED: 'Contrato archivado',
  LOAN_CONTRACT_DOWNLOADED: 'Contrato descargado',
  LOAN_CONTRACT_GENERATED: 'Contrato generado',
  LOAN_CONTRACT_TEMPLATE_VERSIONED: 'Plantilla de contrato versionada',
  LOAN_DISBURSEMENT_REVERSED: 'Desembolso revertido',
  LOAN_DOCUMENT_ARCHIVED: 'Documento del préstamo archivado',
  LOAN_DOCUMENT_DOWNLOADED: 'Documento del préstamo descargado',
  LOAN_DOCUMENT_UPLOADED: 'Documento del préstamo cargado',
  LOAN_GUARANTOR_LINKED: 'Garante vinculado al préstamo',
  LOAN_IDENTITY_DOCUMENT_ATTACHED: 'Identificación adjuntada al préstamo',
  LOAN_INTEREST_RATE_CHANGED: 'Tasa de interés modificada',
  LOAN_LATE_FEE_WAIVED: 'Mora condonada',
  LOAN_PRODUCT_CREATED: 'Producto de préstamo creado',
  LOAN_PRODUCT_DEACTIVATED: 'Producto de préstamo desactivado',
  LOAN_PRODUCT_UPDATED: 'Producto de préstamo modificado',
  LOAN_SIGNED_COPY_DOWNLOADED: 'Copia firmada descargada',
  LOAN_SIGNED_COPY_UPLOADED: 'Copia firmada cargada',
  LOAN_STATUS_CHANGED: 'Estado del préstamo modificado',
  LOAN_WORKOUT_APPLIED: 'Reestructuración aplicada',
  LOAN_WORKOUT_DOCUMENT_DOWNLOADED: 'Documento de reestructuración descargado',
  LOAN_WORKOUT_DOCUMENT_GENERATED: 'Documento de reestructuración generado',
  LOAN_WORKOUT_REQUESTED: 'Reestructuración solicitada',
  MAIN_BRANCH_CHANGED: 'Sucursal principal cambiada',
  MFA_ADMINISTRATIVE_RESET: 'MFA restablecido por un administrador',
  MFA_ATTEMPT_BLOCKED: 'Intento de MFA bloqueado',
  MFA_ENROLLMENT_STARTED: 'Configuración de MFA iniciada',
  MFA_FACTOR_REPLACED: 'Dispositivo de MFA reemplazado',
  MFA_POLICY_UPDATED: 'Política de MFA modificada',
  MFA_RECOVERY_CODES_REGENERATED: 'Códigos de recuperación regenerados',
  MFA_REPLACEMENT_STARTED: 'Reemplazo de MFA iniciado',
  MOBILE_PUSH_DEVICE_REGISTERED: 'Dispositivo móvil registrado',
  MOBILE_PUSH_DEVICE_UNREGISTERED: 'Dispositivo móvil dado de baja',
  NOTIFICATION_PREFERENCE_UPDATED: 'Preferencia de notificaciones modificada',
  NOTIFICATION_SETTING_UPDATED: 'Configuración de notificaciones modificada',
  ON_PREMISES_INITIALIZED: 'Instalación local inicializada',
  OPERATIONAL_ALERT_RESOLVED: 'Alerta operativa resuelta',
  OPERATIONAL_DAY_CLOSED: 'Día operativo cerrado',
  OPERATIONAL_DAY_REOPENED: 'Día operativo reabierto',
  PAYMENT_AGREEMENT_CREATED: 'Acuerdo de pago creado',
  PAYMENT_ATTRIBUTION_REGULARIZED: 'Atribución de pago regularizada',
  PAYMENT_PROMISE_CREATED: 'Promesa de pago registrada',
  PAYMENT_REGISTERED: 'Pago registrado',
  PAYROLL_CALCULATED: 'Nómina calculada',
  PAYROLL_CANCELED: 'Nómina cancelada',
  PAYROLL_CONCEPT_CREATED: 'Concepto de nómina creado',
  PAYROLL_CONCEPT_UPDATED: 'Concepto de nómina modificado',
  PAYROLL_PERIOD_CREATED: 'Período de nómina creado',
  PAYROLL_PRESET_APPLIED: 'Plantilla de nómina aplicada',
  PAYSLIP_DOWNLOADED: 'Volante de pago descargado',
  PORTFOLIO_AGING_BUCKETS_UPDATED: 'Tramos de mora modificados',
  PORTFOLIO_AGING_SNAPSHOT_CREATED: 'Corte de cartera vencida generado',
  PORTFOLIO_ASSIGNMENT_COMPLETED: 'Reasignación de cartera completada',
  PORTFOLIO_ASSIGNMENT_FAILED: 'Reasignación de cartera fallida',
  PORTFOLIO_ASSIGNMENT_QUEUED: 'Reasignación de cartera en cola',
  PORTFOLIO_RATE_SNAPSHOT_CREATED: 'Corte de tasas de cartera generado',
  PORTFOLIO_SEGMENT_CREATED: 'Segmento de cartera creado',
  PORTFOLIO_SEGMENT_UPDATED: 'Segmento de cartera modificado',
  PORTFOLIO_TARGET_CREATED: 'Objetivo de cartera creado',
  PORTFOLIO_TARGET_UPDATED: 'Objetivo de cartera modificado',
  PORTFOLIO_TRANSFERRED: 'Cartera transferida',
  RECONCILIATION_DETECTION_RUN: 'Detección de conciliación ejecutada',
  RECONCILIATION_FINDING_REVIEWED: 'Hallazgo de conciliación revisado',
  REFRESH_TOKEN_REUSE_DETECTED: 'Token de sesión reutilizado',
  REPORT_EXPORTED: 'Reporte exportado',
  SUBSCRIPTION_PURCHASE_REPLAYED: 'Compra de suscripción repetida',
  SUBSCRIPTION_PURCHASE_STARTED: 'Compra de suscripción iniciada',
  TENANT_SETUP_COMPLETED: 'Configuración inicial completada',
  USER_BRANCH_ASSIGNMENTS_CHANGED: 'Sucursales del usuario modificadas',
  USER_BRANCH_AUTO_ASSIGNED: 'Sucursal asignada automáticamente',
  USER_SESSION_REVOKED_BY_OWNER: 'Sesión cerrada por el propietario'
};

const FIELD_LABELS: Record<string, string> = {
  amount: 'Monto',
  clientType: 'Origen de la petición',
  name: 'Nombre',
  description: 'Descripción',
  version: 'Versión',
  capturedAt: 'Capturado el',
  charges: 'Cargos',
  appliedCharges: 'Cargos aplicados',
  lateFeeMode: 'Modo de mora',
  lateFeePercent: 'Tasa de mora',
  fixedPenalty: 'Penalidad fija',
  gracePeriodDays: 'Días de gracia',
  approvalRules: 'Reglas de aprobación',
  maximumAmount: 'Monto máximo',
  minimumAmount: 'Monto mínimo',
  maximumInstallments: 'Cuotas máximas',
  minimumInstallments: 'Cuotas mínimas',
  calculationMethod: 'Método de cálculo',
  requiredDocuments: 'Documentos exigidos',
  requiredGuarantees: 'Garantías exigidas',
  allowedFrequencies: 'Frecuencias permitidas',
  minimumInterestRate: 'Tasa mínima',
  maximumInterestRate: 'Tasa máxima',
  productId: 'Producto',
  productName: 'Producto',
  productVersion: 'Versión del producto',
  productSnapshot: 'Condiciones del producto',
  principal: 'Capital',
  currency: 'Moneda',
  installments: 'Cuotas',
  installmentCount: 'Cuotas',
  installmentNumber: 'Cuota',
  operationalDate: 'Fecha operativa',
  firstPaymentDate: 'Primera cuota',
  dueDate: 'Vencimiento',
  disbursementDate: 'Fecha de desembolso',
  annualInterestRate: 'Tasa anual',
  interestRate: 'Tasa',
  frequency: 'Frecuencia',
  policyVersion: 'Versión de políticas',
  policyVersionId: 'Versión de políticas',
  policyHash: 'Huella de políticas',
  originBranchId: 'Sucursal de origen',
  servicingBranchId: 'Sucursal administradora',
  branchId: 'Sucursal',
  branchName: 'Sucursal',
  approvalRequirement: 'Requisito de aprobación',
  required: 'Requerida',
  minimumApprovals: 'Aprobaciones mínimas',
  ownerApprovalRequired: 'Aprobación del propietario',
  technicalDisbursedAt: 'Registro técnico del desembolso',
  technicalCreatedAtSource: 'Origen de la fecha de creación',
  loanNumber: 'Préstamo',
  receiptNumber: 'Recibo',
  clientName: 'Cliente',
  documentNumber: 'Documento',
  outstandingBefore: 'Mora antes de condonar',
  lateFeeBefore: 'Mora antes',
  lateFeeAfter: 'Mora después',
  waivedAmount: 'Importe condonado',
  accruedAtWaiver: 'Mora acumulada al condonar',
  balanceBefore: 'Saldo anterior',
  balanceAfter: 'Saldo nuevo',
  paymentId: 'Pago',
  entityId: 'Identificador',
  planId: 'Plan',
  planCode: 'Plan',
  billingCycle: 'Ciclo de cobro',
  amountMinor: 'Importe',
  last4: 'Últimos dígitos',
  brand: 'Marca de la tarjeta',
  invoiceId: 'Factura',
  attemptNumber: 'Intento',
  sessionId: 'Sesión',
  target: 'Destino',
  targetId: 'Destino',
  scope: 'Alcance',
  cashRegisterId: 'Caja',
  cashSessionId: 'Jornada de caja',
  employeeId: 'Empleado',
  periodId: 'Período',
  accountCode: 'Cuenta contable',
  entryId: 'Asiento',

  loanId: 'Préstamo',
  clientId: 'Cliente',
  userId: 'Usuario',
  paymentType: 'Tipo de pago',
  principalStrategy: 'Estrategia de abono',
  permissions: 'Permisos',
  roleId: 'Rol',
  roleCode: 'Código del rol',
  requirePasswordChange: 'Cambio de contraseña obligatorio',
  organizationName: 'Empresa',
  reason: 'Motivo',
  method: 'Método',
  changedFields: 'Campos modificados',
  approvalStatus: 'Estado de aprobación',
  status: 'Estado',
  previousStatus: 'Estado anterior',
  newStatus: 'Estado nuevo',
  automatic: 'Aprobación automática',
  assignedTo: 'Asignado a',
  assignedToId: 'Asignado a',
  idempotencyKey: 'Clave de operación',
  deviceId: 'Dispositivo',
  location: 'Ubicación',
  evidenceCount: 'Cantidad de evidencias',
  clientRequirements: 'Requisitos de clientes',
  minimumLoanAmount: 'Préstamo mínimo',
  maximumLoanAmount: 'Préstamo máximo',
  defaultPaymentFrequency: 'Frecuencia predeterminada',
  allowPrincipalPrepayments: 'Abonos a capital',
  sessionDurationMinutes: 'Duración de sesión (minutos)',
  revokedCurrent: 'Sesión actual cerrada',
  revokedCount: 'Sesiones cerradas',
  previousSessionPolicy: 'Política de sesión anterior',
  newSessionPolicy: 'Política de sesión nueva',
  timezone: 'Zona horaria',
  accessStartTime: 'Hora inicial',
  accessEndTime: 'Hora final',
  accessDays: 'Días autorizados',
  localTime: 'Hora local',
  localWeekday: 'Día local',
  policySource: 'Política aplicada',
  scheduleId: 'Horario',
  scheduleName: 'Nombre del horario',
  exceptionId: 'Excepción',
  exceptionName: 'Nombre de la excepción',
  previousScheduleId: 'Horario anterior',
  accessScheduleId: 'Horario nuevo',
  previousValue: 'Valor anterior',
  newValue: 'Valor nuevo',
  performedBy: 'Realizado por',
  fallback: 'Política alternativa',
  subjectType: 'Recurso relacionado',
  locationType: 'Tipo de ubicación',
  locationLabel: 'Nombre de la ubicación',
  source: 'Fuente',
  accuracyMeters: 'Precisión informada (metros)',
  riskFlags: 'Señales para revisión',
  consentObtained: 'Consentimiento registrado',
  captureTimeNormalized: 'Fecha normalizada por el servidor',
  supersedesId: 'Ubicación anterior',
  exactCoordinates: 'Consulta de coordenadas exactas',
  resultCount: 'Resultados consultados',
  filteredByClient: 'Filtro por cliente',
  filteredByLoan: 'Filtro por préstamo',
  filteredByLocationType: 'Filtro por tipo de ubicación',
  filteredByVerificationStatus: 'Filtro por estado de verificación',
  filteredByGeographicArea: 'Filtro por zona geográfica',
  deletedRecordCount: 'Ubicaciones vencidas eliminadas',
  retentionDays: 'Conservación (días)',
  notes: 'Observaciones'
};

const WORD_LABELS: Record<string, string> = {
  ACCESS: 'acceso',
  ACCOUNT: 'cuenta',
  ACTIVATED: 'activado',
  ADDED: 'agregado',
  APPROVAL: 'aprobación',
  APPROVED: 'aprobado',
  ARCHIVED: 'archivado',
  ASSIGNMENT: 'asignación',
  BLOCKED: 'bloqueado',
  CANCELED: 'cancelado',
  CHANGED: 'modificado',
  CLIENT: 'cliente',
  COLLECTION: 'cobranza',
  CONTRACT: 'contrato',
  CREATED: 'creado',
  DEACTIVATED: 'desactivado',
  DELETED: 'eliminado',
  DISBURSED: 'desembolsado',
  DOCUMENT: 'documento',
  ENABLED: 'activado',
  FAILED: 'fallido',
  GENERATED: 'generado',
  LOAN: 'préstamo',
  LOGIN: 'inicio de sesión',
  MEMBER: 'usuario',
  MFA: 'MFA',
  NOTIFICATION: 'notificación',
  ORGANIZATION: 'empresa',
  PASSWORD: 'contraseña',
  PAYMENT: 'pago',
  PROFILE: 'perfil',
  RECEIPT: 'recibo',
  REFRESHED: 'renovado',
  REJECTED: 'rechazado',
  RESET: 'restablecido',
  REVERSED: 'revertido',
  REVOKED: 'revocado',
  ROLE: 'rol',
  SCHEDULE: 'horario',
  SESSION: 'sesión',
  SIGNED: 'firmado',
  SUBMITTED: 'enviado',
  SUCCESS: 'exitoso',
  UPDATED: 'modificado',
  UPLOADED: 'cargado',
  USER: 'usuario',
  VIEWED: 'consultado',
  VOIDED: 'anulado'
};

const SHORT_MONTH_LABELS: Record<string, string> = {
  jan: 'ene',
  feb: 'feb',
  mar: 'mar',
  apr: 'abr',
  may: 'may',
  jun: 'jun',
  jul: 'jul',
  aug: 'ago',
  sep: 'sep',
  oct: 'oct',
  nov: 'nov',
  dec: 'dic'
};

/**
 * Origen del documento, tal como lo nombra quien trabaja con él.
 *
 * El centro de documentos junta siete tablas en una sola lista; sin esto la
 * columna diría `LOAN_SUPPORTING_DOCUMENT` y nadie sabría qué es.
 */
const DOCUMENT_KIND_LABELS: Record<string, string> = {
  CLIENT_DOCUMENT: 'Documento del cliente',
  LOAN_CONTRACT: 'Contrato',
  LOAN_DOCUMENT: 'Documento del préstamo',
  GUARANTEE_DOCUMENT: 'Garantía',
  PAYMENT_RECEIPT: 'Recibo de pago',
  EMPLOYEE_DOCUMENT: 'Documento del empleado',
  PAYSLIP: 'Volante de pago'
};

/**
 * Estado de firma. `NOT_APPLICABLE` no dice «no aplica», que suena a error:
 * dice que ese documento sencillamente no se firma, que es lo normal en un
 * recibo o un volante de pago.
 */
const DOCUMENT_SIGNATURE_LABELS: Record<string, string> = {
  PENDING_SIGNATURE: 'Pendiente de firma',
  SIGNED: 'Firmado',
  REJECTED: 'Rechazado',
  EXPIRED: 'Vencido',
  NOT_APPLICABLE: 'No requiere firma'
};

export function documentKindLabel(value: string | null | undefined): string {
  if (!value) return 'Documento';
  return DOCUMENT_KIND_LABELS[value] ?? humanizeTechnicalCode(value);
}

export function documentSignatureLabel(value: string | null | undefined): string {
  if (!value) return 'Sin estado';
  return DOCUMENT_SIGNATURE_LABELS[value] ?? humanizeTechnicalCode(value);
}

export function shortMonthLabel(value: string): string {
  return SHORT_MONTH_LABELS[value.trim().slice(0, 3).toLowerCase()] ?? value;
}

export function statusLabel(value: string | null | undefined): string {
  if (!value) return 'Sin estado';
  return STATUS_LABELS[value] ?? humanizeTechnicalCode(value);
}

export function frequencyLabel(value: string | null | undefined): string {
  if (!value) return 'Sin frecuencia';
  return FREQUENCY_LABELS[value] ?? humanizeTechnicalCode(value);
}

export function paymentTypeLabel(value: string | null | undefined): string {
  if (!value) return 'Sin tipo';
  return PAYMENT_TYPE_LABELS[value] ?? humanizeTechnicalCode(value);
}

export function requirementLabel(value: string): string {
  return REQUIREMENT_LABELS[value] ?? humanizeTechnicalCode(value);
}

export function auditActionLabel(value: string): string {
  return AUDIT_ACTION_LABELS[value] ?? humanizeTechnicalCode(value);
}

export function entityLabel(value: string): string {
  return ENTITY_LABELS[value] ?? humanizeIdentifier(value);
}

export function fieldLabel(value: string): string {
  return FIELD_LABELS[value] ?? humanizeIdentifier(value);
}

export function displayValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return 'No disponible';
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (typeof value === 'string') {
    /*
     * Una marca de tiempo ISO no la lee nadie. Aparecen dentro de fichas
     * anidadas —«Capturado el: 2026-09-04T02:13:09.175Z»— donde el nombre de
     * la clave ya no está a mano para decidir el formato.
     */
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
      const fecha = new Date(value);
      if (!Number.isNaN(fecha.getTime())) {
        return new Intl.DateTimeFormat('es-DO', {
          day: '2-digit', month: 'short', year: 'numeric',
          hour: 'numeric', minute: '2-digit'
        }).format(fecha);
      }
    }
    if (/^[A-Z][A-Z0-9_]+$/.test(value)) {
      return STATUS_LABELS[value]
        ?? FREQUENCY_LABELS[value]
        ?? PAYMENT_TYPE_LABELS[value]
        ?? GENERAL_CODE_LABELS[value]
        ?? humanizeTechnicalCode(value);
    }
    return value;
  }
  if (Array.isArray(value)) return value.length ? value.map(displayValue).join(', ') : 'Ninguno';
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${fieldLabel(key)}: ${displayValue(item)}`)
      .join(' · ');
  }
  return String(value);
}

export function codeLabel(value: string | null | undefined): string {
  if (!value) return 'No disponible';
  return GENERAL_CODE_LABELS[value]
    ?? STATUS_LABELS[value]
    ?? FREQUENCY_LABELS[value]
    ?? PAYMENT_TYPE_LABELS[value]
    ?? humanizeTechnicalCode(value);
}

export function humanizeTechnicalCode(value: string): string {
  const words = value
    .trim()
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => WORD_LABELS[word.toUpperCase()] ?? word.toLowerCase());
  if (!words.length) return 'No disponible';
  return `${words[0][0]?.toUpperCase() ?? ''}${words[0].slice(1)} ${words.slice(1).join(' ')}`.trim();
}

function humanizeIdentifier(value: string): string {
  const separated = value
    .replace(/([a-záéíóúñ])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .replaceAll('-', ' ')
    .trim()
    .toLowerCase();
  if (!separated) return 'No disponible';
  return `${separated[0].toUpperCase()}${separated.slice(1)}`;
}

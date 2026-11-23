/**
 * Catálogo de errores del servidor, tal como se enseñan.
 *
 * El backend responde `{ code, message, details? }`. Aquí cada código
 * conocido tiene su mensaje —el que se lee—, y cuando procede un título,
 * una lista de pendientes derivada de `details` y una acción que lleva a
 * resolverlo. Un código sin entrada usa el mensaje del servidor si es
 * legible; nunca texto técnico.
 *
 * No se decide nada de negocio aquí: solo cómo se comunica lo que el
 * servidor ya decidió.
 */

export interface ErrorAction {
  label: string;
  route: string;
  query?: Record<string, string>;
}

export interface ErrorCatalogEntry {
  message: string;
  /** Titular corto cuando el error merece un bloque, no una línea. */
  title?: string;
  action?: ErrorAction;
  /**
   * El servidor compone un mensaje con datos que solo él conoce (por
   * ejemplo, el código del arqueo que bloquea). Si es legible se enseña ese;
   * el del catálogo queda como respaldo.
   */
  useServerMessage?: boolean;
}

export const ERROR_CATALOG: Readonly<Record<string, ErrorCatalogEntry>> = {
  // --- Transversales --------------------------------------------------------
  VALIDATION_ERROR: { message: 'Revisa los campos marcados e intenta nuevamente.' },
  PERMISSION_DENIED: { message: 'No tienes permiso para realizar esta acción.' },
  UNIQUE_CONSTRAINT_VIOLATION: { message: 'Este dato ya está registrado.' },
  RELATED_DATA_EXISTS: { message: 'Hay datos relacionados que impiden esta operación.' },
  DATABASE_UNAVAILABLE: { message: 'El servicio no está disponible en este momento. Vuelve a intentarlo en unos segundos.' },
  DATABASE_TIMEOUT: { message: 'La operación tardó demasiado. Intenta nuevamente.' },
  // 409 cuando otra operación tiene el mismo registro (cerrojo, interbloqueo o
  // serialización). No se procesó nada: se puede repetir tal cual.
  OPERATION_UNCERTAIN: { title: 'Sin respuesta del servidor', message: 'No recibimos respuesta y no sabemos si la operación se procesó. Comprueba el estado antes de repetirla.' },
  DATABASE_CONTENTION: { message: 'Otra operación está usando este mismo registro. Espera unos segundos e intenta nuevamente.' },
  IDEMPOTENCY_KEY_REUSED: { message: 'Esta operación ya fue procesada con información diferente.' },
  PAYMENT_INTENT_STALE: { title: 'El préstamo cambió', message: 'El estado del préstamo cambió desde que revisaste el pago (por ejemplo, otro cobro o un débito automático). No se registró nada: revisa los importes y confirma otra vez.' },
  PAYMENT_INTENT_REQUIRED: { message: 'Espera el resumen del pago y revísalo antes de confirmar.' },
  IDEMPOTENCY_CONFLICT: { message: 'Esta operación ya fue procesada con información diferente. Abre de nuevo el formulario para registrar una operación distinta.' },
  // --- Identidad del titular y facturación ------------------------------------------
  TAX_ID_ALREADY_REGISTERED: { title: 'Ya existe una cuenta con esta identificación', message: 'Esta cédula o RNC ya tiene una cuenta registrada. Inicia sesión o pide acceso a su propietario.' },
  TENANT_IDENTITY_LOCKED: { title: 'Identidad legal vinculada', message: 'La identidad legal del titular ya está vinculada a la facturación y no se cambia desde el perfil. Cambiarla requiere un trámite controlado.' },
  TENANT_IDENTITY_INVALID: { title: 'Identificación no válida', message: 'La identificación del titular no es válida para su tipo: una persona física lleva cédula y una empresa lleva RNC.' },
  ALGOBACK_PROVISIONING_REQUIRED: { title: 'Cuenta de facturación pendiente', message: 'La empresa todavía no está dada de alta en la facturación. Revisa el estado en Suscripción antes de contratar.', action: { label: 'Ver suscripción', route: '/suscripcion' } },
  SUBSCRIPTION_READ_ONLY: { message: 'La cuenta está en modo de consulta. Activa un plan para realizar cambios.', action: { label: 'Ver suscripción', route: '/suscripcion' } },
  // --- Sesión y seguridad ---------------------------------------------------------
  ACCESS_TOKEN_REQUIRED: { message: 'Tu sesión no está disponible. Inicia sesión nuevamente.' },
  SESSION_REVOKED: { message: 'Tu sesión fue cerrada. Inicia sesión nuevamente.' },
  REFRESH_TOKEN_INVALID: { message: 'Tu sesión venció. Inicia sesión nuevamente.' },
  PASSWORD_CHANGE_REQUIRED: { message: 'Debes cambiar tu contraseña temporal antes de continuar.', action: { label: 'Cambiar contraseña', route: '/cambiar-clave' } },
  MFA_REQUIRED: { message: 'Debes completar la autenticación multifactor para continuar.' },
  DPOP_TOKEN_BINDING_MISMATCH: { message: 'Esta sesión pertenece a otro navegador. Inicia sesión nuevamente.' },
  DPOP_REPLAY_DETECTED: { message: 'La solicitud de seguridad ya fue utilizada. Intenta nuevamente.' },
  ACCESS_SCHEDULE_ENDED: { message: 'Tu horario de acceso terminó. Inicia sesión dentro del horario permitido.' },
  SESSION_DURATION_EXCEEDED: { message: 'Tu sesión alcanzó la duración permitida. Inicia sesión nuevamente.' },
  SESSION_DURATION_ABOVE_COMPANY_MAXIMUM: { message: 'La duración supera el máximo permitido por la empresa.' },
  // --- Usuarios --------------------------------------------------------------------
  EMAIL_ALREADY_REGISTERED: { message: 'Este correo electrónico ya está registrado.' },
  USERNAME_ALREADY_REGISTERED: { message: 'Este nombre de usuario ya está registrado.' },
  TEAM_MEMBER_NOT_FOUND: { message: 'No se encontró el usuario solicitado.' },
  CASH_DUAL_PROFILE_DENIED: { title: 'Funciones incompatibles', message: 'Este usuario ya tiene un perfil de Cajero u Oficial de caja activo. Finaliza la asignación actual antes de nombrarlo en la otra función.' },
  OPERATIONAL_FUNCTION_OVERLAP_132: { title: 'Ya tiene una función vigente', message: 'Esta persona ya tiene otra función operativa en esas fechas. Finaliza la actual antes de asignar una nueva.' },
  OPERATIONAL_FUNCTION_BRANCH_REQUIRED: { message: 'Selecciona la sucursal de trabajo.' },
  OPERATIONAL_FUNCTION_START_DATE_REQUIRED: { message: 'Indica desde cuándo estará activa esta función.' },
  OPERATIONAL_FUNCTION_BRANCH_INVALID: { message: 'La sucursal seleccionada no está activa o no pertenece al usuario.' },
  OPERATIONAL_FUNCTION_OVERLAP: { title: 'Ya tiene una función vigente', message: 'Esta persona ya tiene otra función operativa en esas fechas. Finaliza la actual antes de asignar una nueva.' },
  CASHIER_ASSIGNMENT_INVALID: { message: 'Revisa la sucursal y la vigencia del cajero.' },
  BUSINESS_OFFICER_WITHOUT_BRANCH: { message: 'Asigna al menos una sucursal al usuario antes de nombrarlo Oficial de negocios.' },
  BUSINESS_OFFICER_HAS_ACTIVE_PORTFOLIO: { title: 'No se puede cambiar la función', message: 'Este Oficial de negocios todavía tiene cartera o seguimientos activos. Transfiérelos antes de cambiar su función.' },
  PORTFOLIO_OFFICER_NOT_ELIGIBLE: { message: 'El usuario seleccionado no es un Oficial de negocios activo y autorizado para la sucursal de este expediente.' },
  // --- Clientes y préstamos -----------------------------------------------------
  CLIENT_EMAIL_ALREADY_REGISTERED: { message: 'Ya existe un cliente con este correo electrónico.' },
  CLIENT_DOCUMENT_ALREADY_REGISTERED: { message: 'Ya existe un cliente con este número de documento.' },
  DOCUMENT_TYPE_MISMATCH: { message: 'El documento cargado no corresponde al tipo registrado para el cliente.' },
  ISSUING_COUNTRY_MISMATCH: { message: 'El país emisor no coincide con el perfil del cliente.' },
  LOAN_NOT_FOUND: { message: 'No se encontró el préstamo solicitado.' },
  LOAN_NOT_ACTIVE: { message: 'Este préstamo no admite pagos en su estado actual.' },
  LOAN_SELF_APPROVAL_DENIED: { title: 'Requiere otra persona', message: 'Esta solicitud fue registrada por ti y la aprobación debe hacerla otra persona.' },
  LOAN_REQUIREMENTS_PENDING: { title: 'Faltan requisitos', message: 'Completa los requisitos pendientes del expediente antes de desembolsar.' },
  CONTRACT_INTEGRITY_FAILURE: { message: 'No fue posible validar la integridad del contrato histórico.' },
  // INVALID_AMOUNT no tiene entrada a propósito: el servidor dice el tope exacto («supera el saldo pendiente de …»).
  // --- Pagos ------------------------------------------------------------------------
  PAYMENT_NOT_FOUND: { message: 'No se encontró el pago solicitado.' },
  PAYMENT_ALREADY_VOIDED: { message: 'Este pago ya fue anulado.' },
  PAYMENT_HAS_LATER_DEPENDENCIES: { title: 'Hay pagos posteriores', message: 'Anúlalos primero, comenzando por el más reciente.' },
  RECEIPT_NOT_FOUND: { message: 'No se encontró el recibo solicitado.' },
  CASH_SESSION_REQUIRED: { title: 'Necesitas una jornada abierta', message: 'Los cobros en efectivo se registran dentro de una jornada de caja abierta.', action: { label: 'Ir a Caja', route: '/caja' } },
  CASH_SESSION_CLOSED: { title: 'Tu jornada de Caja está cerrada', message: 'No puedes registrar el pago porque tu jornada de Caja está cerrada. Pide al oficial que la reabra o espera a la jornada de mañana.', action: { label: 'Ver mi jornada', route: '/caja', query: { vista: 'sessions' } } },
  CASH_SESSION_NOT_FOUND: { message: 'La jornada de caja elegida ya no existe. Vuelve a elegirla.' },
  CASH_SESSION_BRANCH_MISMATCH: { message: 'La jornada elegida es de otra sucursal. Elige una jornada de la sucursal del préstamo.' },
  CASH_SESSION_CURRENCY_MISMATCH: { message: 'La jornada elegida opera en otra moneda que la del préstamo.' },
  CASH_SESSION_RESPONSIBLE_MISMATCH: { message: 'Solo quien responde por esa caja puede registrar cobros en ella. Usa tu propia caja.' },
  CASH_MOVEMENT_NOT_RESPONSIBLE: { message: 'Solo quien responde por esa caja puede registrar movimientos en ella. Para corregirla, usa un ajuste formal.' },
  PAYMENT_METHOD_NOT_AVAILABLE: { message: 'Esa forma de pago no está disponible en esta empresa. Elige otra.' },
  PAYMENT_REFERENCE_REQUIRED: { message: 'Esta forma de pago necesita una referencia verificable: escribe el número de la transferencia, cheque o depósito.' },
  PAYMENT_EVIDENCE_REQUIRED: { message: 'Esta forma de pago necesita evidencia: adjunta el comprobante antes de registrar el pago.' },
  PAYMENT_EVIDENCE_INVALID: { message: 'La evidencia adjunta no es válida o ya se usó en otro pago. Adjúntala de nuevo.' },
  PAYMENT_CHANNEL_MISMATCH: { message: 'El canal indicado no corresponde a la forma de pago elegida.' },
  INVALID_COLLECTOR: { message: 'La persona indicada como cobrador no está activa. Elige otra o marca que tú recibiste el pago.' },
  OVERDUE_INSTALLMENT_MUST_BE_COMPLETED: { title: 'Hay una cuota vencida', message: 'Completa la cuota vencida desde «Pagar cuota pendiente» antes de abonar a capital.' },
  PARTIAL_INSTALLMENT_MUST_BE_COMPLETED: { title: 'Hay una cuota con pago parcial', message: 'Completa el saldo de esa cuota desde «Pagar cuota pendiente» antes de abonar a capital.' },
  NO_PENDING_INSTALLMENTS: { message: 'Este préstamo no tiene cuotas pendientes que cobrar.' },
  PRINCIPAL_PREPAYMENTS_DISABLED: { message: 'La política de la empresa no permite abonos directos a capital.' },
  // --- Caja: jornadas y cierres ---------------------------------------------------
  CASH_MODULE_DISABLED: { message: 'El módulo de Caja no está activo en esta empresa.' },
  CASH_SELF_APPROVAL_DENIED: { title: 'Requiere otra persona', message: 'Este cierre fue declarado por ti y la aprobación debe hacerla otra persona.' },
  CASH_DIFFERENCES_PENDING: { title: 'No se puede aprobar el cierre', message: 'Existen diferencias sin resolver. Resuélvelas o apruébalas como excepción.', action: { label: 'Revisar diferencias', route: '/caja', query: { vista: 'reconciliation' } } },
  CASH_EXCEPTION_DENIED: { message: 'No tienes permiso para aprobar diferencias como excepción.' },
  CASH_VAULT_DAY_HAS_PENDING_WORK: { title: 'No se puede cerrar la bóveda', message: 'Hay trabajo pendiente que mueve efectivo.', action: { label: 'Revisar pendientes', route: '/caja', query: { vista: 'sessions' } } },
  CASH_AUDIT_BLOCKS_CLOSURE: { title: 'Hay un arqueo en curso', message: 'Hay un arqueo en curso sobre esta caja, custodia o bóveda. Debe resolverse o cancelarse antes de cerrar.', useServerMessage: true, action: { label: 'Ver arqueos', route: '/caja', query: { vista: 'reconciliation' } } },
  CASH_CUSTODY_CASHIERS_PENDING: { title: 'No se puede cerrar la custodia', message: 'Hay jornadas de cajeros sin cerrar.', action: { label: 'Ver jornadas', route: '/caja', query: { vista: 'sessions' } } },
  CASH_CUSTODY_DELIVERIES_PENDING: { title: 'No se puede cerrar la custodia', message: 'Existen entregas sin confirmar.', action: { label: 'Ver entregas', route: '/caja' } },
  CASH_CUSTODY_DIFFERENCE_PENDING: { title: 'No se puede aprobar el cuadre', message: 'Existe una diferencia pendiente. Resuélvela o apruébala como excepción.', action: { label: 'Revisar diferencias', route: '/caja', query: { vista: 'reconciliation' } } },
  CASH_CUSTODY_SELF_APPROVAL_DENIED: { title: 'Requiere otra persona', message: 'Este cuadre es tuyo y la aprobación debe hacerla otra persona.' },
  CASH_DELIVERY_ALREADY_PENDING: { message: 'Ya existe una entrega pendiente de confirmación para esta caja. Confírmala o cancélala antes de registrar otra.' },
  CASH_DELIVERY_NOT_PENDING: { message: 'Esta entrega ya fue confirmada, rechazada o cancelada.' },
  CASH_ADDITIONAL_FUND_REQUIRES_DELIVERY: { message: 'Esta caja está asignada a un cajero: el oficial registra una entrega de fondo y el cajero la confirma.' },
  CASH_DISBURSEMENT_SESSION_REQUIRED: { title: 'Necesitas una jornada abierta', message: 'Un desembolso en efectivo sale de una caja abierta. Abre tu jornada o indica de qué caja se entrega.', action: { label: 'Ir a Caja', route: '/caja' } },
  CASH_OPERATIONAL_DAY_CLOSED: { message: 'La fecha operativa ya está cerrada: no admite operaciones nuevas.' },
  CASH_VAULT_DAY_CLOSED: { message: 'El día de bóveda está cerrado. Abre uno nuevo para operar.', action: { label: 'Ir a bóveda', route: '/caja', query: { vista: 'cash' } } },
  CASH_SESSION_IMMUTABLE: { message: 'La jornada de caja ya no admite cambios.' },
  CASH_TRANSFER_INVALID_TRANSITION: { message: 'El traslado no admite ese paso en su estado actual. Recarga para ver su estado.' },
  CASH_TRANSFER_ALREADY_CLOSED: { message: 'Este traslado ya terminó.' },
  CASH_TRANSFER_CASHIER_TO_CASHIER_DENIED: { message: 'El efectivo no pasa de un cajero a otro directamente: va por el oficial de caja.' },
  CASH_FUND_DELIVERY_INVALID_TRANSITION: { message: 'La entrega no admite ese paso en su estado actual. Recarga para ver su estado.' },
  CASH_AUDIT_INVALID_TRANSITION: { message: 'El arqueo no admite ese paso en su estado actual.' },
  CASH_LIMIT_EXCEPTION_INVALID_TRANSITION: { message: 'La excepción de límite no admite ese paso en su estado actual.' }
};

/**
 * Los `details` de un error, en frases.
 *
 * El servidor manda contadores con nombre (`openSessions: 2`); aquí cada
 * uno se convierte en «2 jornadas de caja sin cerrar». Un detalle sin
 * traducción no se enseña: antes que un nombre interno, nada.
 */
const DETAIL_LABELS: Readonly<Record<string, [singular: string, plural: string]>> = {
  openSessions: ['1 jornada de caja sin cerrar', '{n} jornadas de caja sin cerrar'],
  openCustodies: ['1 custodia de oficial sin cerrar', '{n} custodias de oficial sin cerrar'],
  pendingDeliveries: ['1 entrega de efectivo sin confirmar', '{n} entregas de efectivo sin confirmar'],
  pendingTransfers: ['1 traslado en curso', '{n} traslados en curso'],
  openDifferences: ['1 diferencia sin resolver', '{n} diferencias sin resolver'],
  pendingDifferences: ['1 diferencia sin resolver', '{n} diferencias sin resolver'],
  missingRequirements: ['1 requisito pendiente', '{n} requisitos pendientes']
};

export function detailItems(details: unknown): string[] {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return [];
  const items: string[] = [];
  for (const [key, value] of Object.entries(details as Record<string, unknown>)) {
    const labels = DETAIL_LABELS[key];
    if (!labels) continue;
    const count = Array.isArray(value) ? value.length : Number(value);
    if (!Number.isFinite(count) || count <= 0) continue;
    items.push(count === 1 ? labels[0] : labels[1].replace('{n}', String(count)));
  }
  return items;
}

/** Permisos que el servidor dijo que faltan, si los dijo. */
export function requiredPermissions(details: unknown): string[] {
  if (!details || typeof details !== 'object') return [];
  const value = (details as Record<string, unknown>)['permissions'];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/**
 * Guardas de PostgreSQL que llegan como `RAISE EXCEPTION 'CÓDIGO'` (P0001).
 *
 * Son la última línea de defensa: normalmente el servicio rechaza antes con
 * su propio código, pero cuando la base responde primero —una carrera, un
 * SQL directo, una regla que solo vive en un disparador— el cliente recibe
 * el mismo contrato `{ code, message }` y no un 500 sin explicación.
 *
 * Los mensajes hablan de lo que la persona intentó, no de la regla interna.
 * Un código sin entrada cae en un 409 con el código y un texto genérico:
 * nunca se filtra el texto crudo de la base.
 */
export const DATABASE_GUARD_MESSAGES: Readonly<Record<string, string>> = {
  INTERNAL_FULL_STORE_FORBIDDEN: 'El acceso interno no puede publicarse como producto de tienda.',
  INTERNAL_FULL_REMOTE_REQUIRED: 'El acceso interno requiere una suscripción real confirmada con AlgoBack.',
  TENANT_IDENTITY_LOCKED_133: 'La identidad legal del titular ya está vinculada a la facturación y no se cambia desde el perfil. Cambiarla requiere un trámite controlado.',
  // --- Bitácora de auditoría (147) ---------------------------------------
  AUDIT_RETENTION_TENANT_MISMATCH: 'La depuración de la bitácora solo procede sobre la empresa de la sesión.',
  AUDIT_ERASURE_TENANT_REQUIRED: 'La supresión de auditoría necesita la empresa de la sesión.',
  AUDIT_ERASURE_REQUIRES_TOMBSTONE: 'La auditoría de un cliente solo se suprime al anonimizarlo o eliminarlo.',
  // --- Segregación de funciones (148) -------------------------------------
  LOAN_TERM_EDIT_IMMUTABLE: 'La constancia de quién modificó las condiciones de un préstamo no se corrige ni se borra.',
  ACCOUNTING_REVERSAL_REQUEST_IMMUTABLE: 'Una solicitud de reversión resuelta no cambia.',
  ACCOUNTING_REVERSAL_REQUEST_INVALID: 'La solicitud de reversión no corresponde al asiento indicado.',
  OPERATIONAL_DAY_TENANT_CONTEXT_REQUIRED: 'La operación requiere el contexto de la empresa de la sesión.',
  // --- Jornadas, cierres y movimientos ------------------------------------
  CASH_OPERATION_CODE_IMMUTABLE: 'El número de una operación de caja emitida no se modifica.',
  CASH_SESSION_IMMUTABLE: 'La jornada de caja ya no admite cambios.',
  CASH_SESSION_OPENING_IMMUTABLE: 'El fondo inicial de una jornada abierta no se modifica.',
  CASH_SESSION_CANNOT_BE_DELETED: 'Una jornada de caja no se borra: se cierra o se cancela.',
  CASH_CLOSURE_IMMUTABLE: 'La declaración de cierre ya está registrada y no se edita.',
  CASH_CLOSURE_ALREADY_CLOSED: 'Este cierre ya fue procesado.',
  CASH_CLOSURE_CANNOT_BE_DELETED: 'Una declaración de cierre no se borra.',
  CASH_MOVEMENT_IMMUTABLE: 'Un movimiento de caja registrado no se edita; regístralo de nuevo o reviértelo.',
  CASH_MOVEMENT_INVALID_TRANSITION: 'Ese cambio de estado del movimiento no está permitido.',
  CASH_MOVEMENT_CANNOT_BE_DELETED: 'Un movimiento de caja no se borra: se reversa.',
  CASH_MOVEMENT_SOURCE_BOUND: 'Ese movimiento está atado a una operación y no se puede tocar por separado.',
  CASH_OPERATIONAL_DAY_CLOSED: 'La fecha operativa ya está cerrada: no admite operaciones nuevas.',
  CASH_BRANCH_CURRENCY_MISMATCH: 'La moneda no coincide con la de la sucursal.',
  CASH_DENOMINATION_IMMUTABLE: 'El desglose de denominaciones registrado no se edita.',
  CASH_DENOMINATION_CANNOT_BE_DELETED: 'Un desglose de denominaciones no se borra.',
  CASH_REGISTER_ASSIGNMENT_ALREADY_FINISHED: 'Esa asignación de caja ya terminó.',
  CASH_DUAL_PROFILE_DENIED: 'Este usuario ya tiene perfil activo incompatible. La separación de funciones no permite ser Cajero y Oficial de caja al mismo tiempo.',
  CASH_SOD_CONFLICT_134: 'Existen perfiles activos incompatibles entre Cajero y Oficial de caja. Finaliza conflicto antes de continuar.',
  // --- Entregas, custodias y bóveda -----------------------------------------
  CASH_FUND_DELIVERY_IMMUTABLE: 'Una entrega de efectivo registrada no se edita.',
  CASH_FUND_DELIVERY_INVALID_TRANSITION: 'La entrega de efectivo no admite ese paso en su estado actual.',
  CASH_FUND_DELIVERY_ALREADY_CLOSED: 'Esta entrega ya fue confirmada, rechazada o cancelada.',
  CASH_FUND_DELIVERY_CANNOT_BE_DELETED: 'Una entrega de efectivo no se borra.',
  CASH_CUSTODY_IMMUTABLE: 'La custodia ya no admite cambios.',
  CASH_CUSTODY_ALREADY_CLOSED: 'Esta custodia ya está cerrada.',
  CASH_CUSTODY_CANNOT_BE_DELETED: 'Una custodia no se borra: se cierra.',
  CASH_OFFICER_DENOMINATION_IMMUTABLE: 'El efectivo en custodia del oficial no se edita a mano.',
  CASH_OFFICER_DENOMINATION_CANNOT_BE_DELETED: 'El efectivo en custodia del oficial no se borra.',
  CASH_VAULT_DAY_CLOSED: 'El día de bóveda está cerrado: abre uno nuevo para operar.',
  CASH_VAULT_DAY_ALREADY_CLOSED: 'Este día de bóveda ya está cerrado.',
  CASH_VAULT_DAY_IMMUTABLE: 'Un día de bóveda cerrado no se edita.',
  CASH_VAULT_DAY_INVALID_TRANSITION: 'El día de bóveda no admite ese cambio de estado.',
  CASH_VAULT_DAY_CANNOT_BE_DELETED: 'Un día de bóveda no se borra.',
  CASH_VAULT_DAY_COUNT_IMMUTABLE: 'El conteo de cierre de bóveda ya está registrado.',
  CASH_VAULT_DAY_COUNT_CANNOT_BE_DELETED: 'Un conteo de bóveda no se borra.',
  CASH_VAULT_MOVEMENT_IMMUTABLE: 'Un movimiento de bóveda registrado no se edita.',
  CASH_VAULT_MOVEMENT_INVALID_TRANSITION: 'El movimiento de bóveda no admite ese cambio de estado.',
  CASH_VAULT_MOVEMENT_CANNOT_BE_DELETED: 'Un movimiento de bóveda no se borra: se reversa.',
  CASH_VAULT_MOVEMENT_BACKS_POSTED_DISPATCH: 'Ese movimiento respalda un traslado ya despachado y no se puede tocar.',
  CASH_VAULT_MOVEMENT_TRANSFER_NOT_FOUND: 'El traslado al que se asocia el movimiento no existe.',
  CASH_VAULT_MOVEMENT_TRANSFER_MISMATCH: 'El movimiento no coincide con la bóveda, moneda o importe del traslado.',
  CASH_VAULT_DENOMINATION_IMMUTABLE: 'El inventario de denominaciones de la bóveda no se edita a mano.',
  CASH_VAULT_DENOMINATION_CANNOT_BE_DELETED: 'El inventario de la bóveda no se borra.',
  CASH_VAULT_DENOMINATION_SUM_MISMATCH: 'Las denominaciones no suman el importe del movimiento.',
  // --- Traslados -------------------------------------------------------------
  CASH_TRANSFER_IMMUTABLE: 'El traslado ya no admite cambios.',
  CASH_TRANSFER_INVALID_TRANSITION: 'El traslado no admite ese paso en su estado actual.',
  CASH_TRANSFER_ALREADY_CLOSED: 'Este traslado ya terminó.',
  CASH_TRANSFER_CASHIER_TO_CASHIER_DENIED: 'El efectivo no pasa de un cajero a otro directamente: va por el oficial de caja.',
  CASH_TRANSFER_MOVEMENT_DUPLICATES: 'Ese tramo del traslado ya tiene su movimiento registrado.',
  // --- Arqueos, diferencias y límites ------------------------------------
  CASH_AUDIT_IMMUTABLE: 'El arqueo ya no admite cambios.',
  CASH_AUDIT_INVALID_TRANSITION: 'El arqueo no admite ese paso en su estado actual.',
  CASH_AUDIT_ALREADY_CLOSED: 'Este arqueo ya está resuelto o cancelado.',
  CASH_AUDIT_COUNT_IMMUTABLE: 'El conteo declarado del arqueo no se edita.',
  CASH_AUDIT_LINES_IMMUTABLE: 'Las líneas del arqueo no se editan.',
  CASH_DIFFERENCE_IMMUTABLE: 'La diferencia de caja no se edita: se resuelve por su flujo.',
  CASH_DIFFERENCE_ALREADY_CLOSED: 'Esta diferencia ya está cerrada.',
  CASH_DIFFERENCE_CANNOT_BE_DELETED: 'Una diferencia de caja no se borra.',
  CASH_DIFFERENCE_EVENT_IMMUTABLE: 'El historial de la diferencia no se edita.',
  CASH_LIMIT_EXCEPTION_IMMUTABLE: 'La excepción de límite ya no admite cambios.',
  CASH_LIMIT_EXCEPTION_INVALID_TRANSITION: 'La excepción de límite no admite ese paso en su estado actual.',
  CASH_LIMIT_EXCEPTION_ALREADY_CLOSED: 'Esta excepción de límite ya fue decidida o consumida.',
  CASH_LEGACY_NOTHING_TO_REGULARIZE: 'No hay efectivo histórico pendiente que regularizar.',
  CASH_LEGACY_AMOUNT_MISMATCH: 'El importe no coincide con el efectivo histórico pendiente.',
  CASH_LEGACY_OVER_REGULARIZED: 'Se intentó regularizar más efectivo histórico del que existe.',
  CASH_LEGACY_REGULARIZATION_IMMUTABLE: 'Una regularización de efectivo histórico no se edita.',
  CASH_LEGACY_REGULARIZATION_CANNOT_BE_DELETED: 'Una regularización de efectivo histórico no se borra.',
  // --- Préstamos y personas ----------------------------------------------------
  LOAN_DISBURSEMENT_CASH_MOVEMENT_MISSING: 'El desembolso en efectivo no tiene su salida de caja registrada.',
  LOAN_DISBURSEMENT_CASH_MOVEMENT_MISMATCH: 'La salida de caja no coincide con el desembolso.',
  // 140: cartera devengada, provisión y castigo.
  LOAN_CHARGED_OFF: 'El préstamo está castigado: ya no devenga ni se provisiona, y lo que cobre es recuperación.',
  LOAN_CHARGE_OFF_NOT_ALLOWED: 'Solo se castiga un préstamo desembolsado con saldo.',
  LOAN_CHARGE_OFF_IMMUTABLE: 'Un castigo decidido no cambia ni se borra.',
  LOAN_CHARGE_OFF_EVENT_INVALID: 'El castigo se aplica con su propio hecho contable.',
  LOAN_ACCOUNTING_POSITION_STALE: 'La posición contable del préstamo cambió mientras se calculaba: vuelve a intentarlo.',
  LOAN_ACCOUNTING_POSITION_NEGATIVE: 'La operación dejaría negativo lo reconocido por cobrar del préstamo.',
  LOAN_ACCOUNTING_ADJUSTMENT_IMMUTABLE: 'Un ajuste contable de cartera no se edita: lo corrige el siguiente.',
  LOAN_ACCOUNTING_ADJUSTMENT_UNBALANCED: 'El ajuste contable del préstamo no coincide con su hecho contable.',
  PORTFOLIO_OFFICER_NOT_ELIGIBLE: 'El usuario seleccionado no es un Oficial de negocios activo y autorizado para la sucursal de este expediente. Su rol no basta: la elegibilidad la da la función operativa.',
  OPERATIONAL_FUNCTION_OVERLAP_132: 'Esta persona ya tiene otra función operativa vigente en esas fechas. Finaliza la actual antes de asignar una nueva.',
  OPERATIONAL_FUNCTION_CONFLICT_132: 'Esta persona tiene funciones operativas en conflicto. Revisa sus asignaciones.',
  CASHIER_IDENTITY_SEQUENCE_EXHAUSTED_132: 'Se agotó la numeración de códigos de cajero de la empresa.',
  CASHIER_IDENTITY_SEQUENCE_EXHAUSTED_158: 'Se agotó la numeración de códigos de cajero de la empresa.',
  // --- Capa fiscal (142) -------------------------------------------------------
  FISCAL_CONFIGURATION_IMMUTABLE: 'Una configuración fiscal publicada no se edita: se publica la siguiente versión.',
  FISCAL_CONFIGURATION_VERSION_INVALID: 'Otra persona publicó una versión al mismo tiempo: vuelve a intentarlo.',
  FISCAL_COUNTERPARTY_REQUIRED: 'Ese tipo de comprobante exige identificar a la contraparte (RNC, cédula o proveedor del exterior).',
  FISCAL_DOCUMENT_IMMUTABLE: 'Un comprobante fiscal no se edita ni se borra: se anula o se modifica con una nota.',
  FISCAL_DOCUMENT_TOTALS_MISMATCH: 'Los totales del comprobante no coinciden con sus líneas.',
  FISCAL_DOCUMENT_TYPE_IMMUTABLE: 'El catálogo de tipos de comprobante lo publican las migraciones.',
  FISCAL_DOCUMENT_TYPE_NOT_ALLOWED: 'Ese tipo de comprobante no corresponde a la operación.',
  FISCAL_DOCUMENT_VOID_DATE_INVALID: 'La anulación no puede ser anterior a la emisión del comprobante.',
  FISCAL_IDENTITY_MISMATCH: 'El perfil tributario debe usar la identidad fiscal declarada de la empresa.',
  FISCAL_IDENTITY_NOT_DECLARED: 'Declara primero la identidad fiscal (RNC o cédula) de la empresa.',
  FISCAL_IR2_MAPPING_INVALID: 'La cuenta no corresponde a esa línea del IR-2 (clase, ejercicio o perfil distintos).',
  FISCAL_ISSUER_MODE_MISMATCH: 'El perfil tributario no permite emitir ese tipo de comprobante (NCF o e-CF).',
  FISCAL_JOURNAL_LINK_INVALID: 'El comprobante debe enlazar el asiento vigente de su operación.',
  FISCAL_MODIFIED_DOCUMENT_INVALID: 'El comprobante modificado no corresponde a la nota.',
  FISCAL_NCF_NOT_TAKEN: 'Ese NCF no pertenece a una secuencia autorizada o todavía no se ha asignado.',
  FISCAL_NCF_VOIDED: 'Ese NCF ya fue anulado.',
  FISCAL_NONDEDUCTIBLE_ACCOUNT_INVALID: 'Un gasto no deducible se define sobre una cuenta de gasto que admite movimientos.',
  FISCAL_PERIOD_FILED: 'Ese período ya fue presentado a la DGII: una corrección requiere una declaración rectificativa.',
  FISCAL_REPLACED_DOCUMENT_INVALID: 'Solo se sustituye un comprobante anulado del mismo sentido.',
  FISCAL_REPORT_IMMUTABLE: 'Una exportación fiscal no se edita: se genera una nueva versión.',
  FISCAL_SEQUENCE_IMMUTABLE: 'Una secuencia autorizada no cambia su rango ni retrocede.',
  FISCAL_SEQUENCE_INVALID: 'La secuencia debe empezar en su primer número.',
  FISCAL_SEQUENCE_OVERLAP: 'El rango se superpone con otra secuencia del mismo tipo.',
  FISCAL_SEQUENCE_UNAVAILABLE: 'No hay una secuencia NCF autorizada y vigente con números disponibles para ese tipo.',
  FISCAL_SOURCE_AMOUNT_MISMATCH: 'El comprobante no coincide con los importes de la operación que documenta.',
  FISCAL_SOURCE_INVALID: 'La operación de origen no admite ese comprobante.',
  FISCAL_TAX_ACCOUNT_INVALID: 'La cuenta no corresponde a ese impuesto (clase, estado o movimiento).',
  FISCAL_TAX_CODE_INVALID: 'El código tributario no está vigente o no aplica a esa línea.',
  // --- Nómina (141) --------------------------------------------------------
  PAYROLL_ALREADY_PAID: 'La nómina ya tiene un pago bancario registrado: no se cancela ni cambia su neto, moneda o sucursal.'
};

/** Un `RAISE EXCEPTION` de dominio se reconoce por su forma: CÓDIGO_EN_MAYÚSCULAS. */
export function isDomainGuardCode(message: string): boolean {
  return /^[A-Z][A-Z0-9_]{3,80}$/.test(message);
}

export function databaseGuardMessage(code: string): string {
  return DATABASE_GUARD_MESSAGES[code]
    ?? 'La operación no está permitida en el estado actual del registro.';
}
// Internal plans are remote subscriptions, never local/store products.

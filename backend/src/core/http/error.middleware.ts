import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { config } from '../config/environment.js';
import { isDatabaseUnavailable } from '../database/connection.js';
import type { AuthenticatedRequest } from '../../shared/types.js';
import { databaseGuardMessage, isDomainGuardCode } from './database-guard-catalog.js';

export const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  if (error instanceof ZodError) {
    const flattened = error.flatten();
    res.status(400).json({
      code: 'VALIDATION_ERROR',
      message: 'Revisa los datos enviados.',
      errors: flattened.fieldErrors,
      globalErrors: flattened.formErrors
    });
    return;
  }

  const bodyError = error as {
    status?: number;
    type?: string;
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
  if (bodyError.status === 503 && [
    'DATABASE_TENANT_BUSY', 'DATABASE_QUEUE_FULL', 'DATABASE_QUEUE_TIMEOUT', 'DATABASE_REQUEST_ABORTED'
  ].includes(bodyError.code ?? '')) {
    res.setHeader('Retry-After', '1');
  }
  if (bodyError.status === 400 && bodyError.type === 'entity.parse.failed') {
    res.status(400).json({ message: 'El cuerpo JSON no es válido.' });
    return;
  }
  /**
   * Error controlado: lo construye el propio código con un `code` y un
   * mensaje pensados para leerse.
   *
   * Incluye el rango 5xx a propósito. Un fallo de una dependencia externa
   * —el servidor de correo de la empresa, por ejemplo— es un 502 y sigue
   * siendo un mensaje que la persona necesita ver: antes caía al 500
   * genérico y la pantalla solo decía "Ocurrió un error inesperado", con lo
   * que nadie podía saber si era el host, el puerto o las credenciales.
   */
  if (
    bodyError.status
    && bodyError.status >= 400
    && bodyError.status < 600
    && bodyError.code
    && bodyError.message
  ) {
    res.status(bodyError.status).json({
      code: bodyError.code,
      message: bodyError.message,
      ...(bodyError.details ? { details: bodyError.details } : {}),
      ...(bodyError.status >= 500
        ? { requestId: String(res.locals.requestId ?? 'sin-id') }
        : {})
    });
    return;
  }
  /*
   * Error controlado sin `code` (`throw { status: 403, message }`). Caía al 500
   * genérico: un rechazo legítimo parecía una avería y se registraba como tal.
   */
  if (bodyError.status && bodyError.status >= 400 && bodyError.status < 500 && bodyError.message) {
    res.status(bodyError.status).json({ message: bodyError.message });
    return;
  }
  // Los errores del antivirus (503/504) ya los cubre el bloque anterior:
  // son errores controlados con código y mensaje propios.

  const pgError = error as {
    code?: string;
    constraint?: string;
    routine?: string;
    schema?: string;
    table?: string;
    column?: string;
  };

  /**
   * La base no está disponible ahora mismo.
   *
   * Es distinto de un error de la aplicación: la petición no tenía nada
   * malo y volver a intentarla tiene sentido. Decirlo como 503 con
   * `Retry-After` permite que el cliente lo distinga de un fallo suyo y que
   * un balanceador retire la instancia en vez de servir errores.
   */
  if (isDatabaseUnavailable(error)) {
    console.error(
      `[${String(res.locals.requestId ?? 'sin-id')}] PostgreSQL no disponible: `
      + `${pgError.code ?? 'sin código'}`
    );
    res.setHeader('Retry-After', '5');
    res.status(503).json({
      code: 'DATABASE_UNAVAILABLE',
      message: 'El servicio no está disponible en este momento. '
        + 'Vuelve a intentarlo en unos segundos.',
      requestId: String(res.locals.requestId ?? 'sin-id')
    });
    return;
  }
  if (pgError.code === '23505') {
    const conflicts: Record<string, { code: string; message: string; }> = {
      party_affiliations_tenant_id_member_reference_key: {code:'MEMBER_REFERENCE_USED',message:'Ese número de socio ya está en el historial. Utiliza la numeración automática o una referencia disponible.'},
      affiliation_registration_key_185: {code:'MEMBER_REGISTRATION_KEY_REUSED',message:'Esta solicitud ya se utilizó. Actualiza el expediente antes de continuar.'},
      // 189: dos registros simultáneos del mismo depósito bancario; uno gana y el otro se informa como duplicado.
      customer_account_bank_deposits_reference_189: {code:'ACCOUNT_BANK_DEPOSIT_DUPLICATE',message:'Esa referencia ya está registrada para ese banco.'},
      customer_account_bank_deposits_check_189: {code:'ACCOUNT_BANK_DEPOSIT_DUPLICATE',message:'Ese cheque ya está registrado.'},
      customer_account_bank_deposits_representation_189: {code:'ACCOUNT_BANK_DEPOSIT_DUPLICATE',message:'Ese cheque devuelto ya se volvió a presentar.'},
      customer_account_bank_deposit_reversals_live_189: {code:'ACCOUNT_BANK_DEPOSIT_REVERSAL_EXISTS',message:'Este depósito ya tiene un reverso pedido, en revisión o hecho.'},
      // 197: una carrera entre dos propuestas o confirmaciones de cumplimiento.
      compliance_profile_one_proposed_197: {code:'COMPLIANCE_PROFILE_PENDING',message:'Ya hay una propuesta de perfil regulatorio pendiente. Decide o retira esa antes de proponer otra.'},
      compliance_profile_one_approved_197: {code:'COMPLIANCE_STALE',message:'Otra persona cambió el perfil regulatorio. Vuelve a consultarlo.'},
      compliance_officer_one_proposed_role_197: {code:'COMPLIANCE_DESIGNATION_PENDING',message:'Ya hay una designación pendiente para ese cargo.'},
      compliance_officer_one_active_role_197: {code:'COMPLIANCE_STALE',message:'Otra persona cambió la designación vigente. Vuelve a consultarla.'},
      compliance_officer_one_active_user_197: {code:'COMPLIANCE_DESIGNEE_ALREADY_ACTIVE',message:'Esa persona ya tiene una designación vigente.'},
      compliance_policy_one_draft_197: {code:'COMPLIANCE_POLICY_DRAFT_EXISTS',message:'La política ya tiene un borrador pendiente.'},
      compliance_policy_one_approved_197: {code:'COMPLIANCE_STALE',message:'Otra persona cambió la política. Vuelve a consultarla.'},
      compliance_policies_tenant_id_code_key: {code:'COMPLIANCE_POLICY_CODE_EXISTS',message:'Ya existe una política con ese código.'},
      compliance_evidence_tenant_id_target_type_target_id_sha256_key: {code:'COMPLIANCE_EVIDENCE_DUPLICATE',message:'Ese archivo ya está adjunto a este registro.'},
      users_normalized_email_key: {
        code: 'EMAIL_ALREADY_REGISTERED',
        message: 'Este correo electrónico ya está registrado.'
      },
      users_normalized_username_key: {
        code: 'USERNAME_ALREADY_REGISTERED',
        message: 'Este nombre de usuario ya está registrado.'
      },
      clients_tenant_normalized_email_key: {
        code: 'CLIENT_EMAIL_ALREADY_REGISTERED',
        message: 'Ya existe un cliente con este correo electrónico.'
      },
      clients_tenant_document_key: {
        code: 'CLIENT_DOCUMENT_ALREADY_REGISTERED',
        message: 'Ya existe un cliente con este número de documento.'
      },
      clients_tenant_passport_key: {
        code: 'CLIENT_DOCUMENT_ALREADY_REGISTERED',
        message: 'Ya existe un cliente con este número de documento.'
      },
      geolocation_current_client_label_key: {
        code: 'GEOLOCATION_NAME_ALREADY_EXISTS',
        message: 'Ya existe una ubicación vigente con ese nombre y tipo.'
      }
    };
    const conflict = pgError.constraint ? conflicts[pgError.constraint] : undefined;
    res.status(409).json(conflict ?? {
      code: 'UNIQUE_CONSTRAINT_VIOLATION',
      message: 'El valor indicado ya está registrado.'
    });
    return;
  }
  /*
   * Exclusión (23P01): dos filas que no pueden convivir en el mismo rango.
   *
   * La restricción lleva el nombre de la regla —`OPERATIONAL_FUNCTION_OVERLAP_132`,
   * una persona con dos funciones operativas vigentes a la vez— y ese nombre
   * es el código que la pantalla ya sabe traducir. Sin esto caía al 500
   * «Ocurrió un error inesperado» y nombrar a un Cajero que ya tenía otra
   * función parecía una avería del servicio en vez de un conflicto que la
   * persona puede resolver.
   */
  if (pgError.code === '23P01') {
    const guard = pgError.constraint && isDomainGuardCode(pgError.constraint)
      ? pgError.constraint
      : '';
    res.status(409).json({
      code: guard || 'CONFLICTING_RANGE',
      message: guard
        ? databaseGuardMessage(guard)
        : 'Ya existe un registro vigente que se solapa con el indicado.'
    });
    return;
  }
  if (pgError.code === '23503') {
    res.status(400).json({
      code: 'RELATED_DATA_EXISTS',
      message: 'Hay datos relacionados que impiden esta operación.'
    });
    return;
  }
  if (pgError.code === '57014') {
    res.status(504).json({
      code: 'DATABASE_TIMEOUT',
      message: 'La base de datos tardó demasiado en responder. Intenta nuevamente.'
    });
    return;
  }
  /*
   * Contención: otra operación tiene el mismo préstamo, caja o cierre
   * (lock_timeout, 55P03), dos transacciones se bloquearon mutuamente y
   * PostgreSQL deshizo una (40P01) o falló la serialización (40001). Ninguna
   * dejó nada a medias; la respuesta es «vuelve a intentarlo», no un 500.
   */
  if (pgError.code === '55P03' || pgError.code === '40P01' || pgError.code === '40001') {
    res.status(409).json({
      code: 'DATABASE_CONTENTION',
      message: 'Otra operación está usando este mismo registro. Intenta nuevamente en unos segundos.'
    });
    return;
  }
  if (
    pgError.code === 'P0001'
    && error instanceof Error
    && error.message === 'PORTFOLIO_OFFICER_NOT_ELIGIBLE'
  ) {
    res.status(409).json({
      code: 'PORTFOLIO_OFFICER_NOT_ELIGIBLE',
      message: 'El usuario seleccionado no es un Oficial de negocios activo y '
        + 'autorizado para la sucursal de este expediente. Su rol no basta: la '
        + 'elegibilidad la da la función operativa.'
    });
    return;
  }
  /*
   * Guardas contables de PostgreSQL (120–122). Son la última línea de defensa
   * y a veces la primera que responde (un asiento en período cerrado lo
   * rechaza la base antes que nadie). No se devuelven crudas: cada código se
   * traduce a un error de dominio con mensaje legible; el resto de códigos
   * contables no listados caen en un 409 genérico sin detalles internos.
   */
  if (pgError.code === 'P0001' && error instanceof Error && error.message.startsWith('ACCOUNTING_')) {
    const accountingGuards: Record<string, string> = {
      ACCOUNTING_PERIOD_CLOSED: 'El período contable de esa fecha está cerrado o en cierre: no admite asientos nuevos.',
      ACCOUNTING_REPORT_MAPPING_INVALID: 'La cuenta no pertenece a la sección de esa línea de reporte.',
      ACCOUNTING_REPORT_LINE_IMMUTABLE: 'Una línea de reporte no cambia de estado, sección ni clave: crea otra.',
      ACCOUNTING_PERIOD_WORKFLOW_REQUIRED: 'El estado de un período contable solo cambia por el flujo formal de cierre o reapertura.',
      ACCOUNTING_PERIOD_INVALID_TRANSITION: 'Esa transición del período contable no está permitida.',
      ACCOUNTING_PERIOD_REOPEN_REASON_REQUIRED: 'Reabrir un período contable exige un motivo.',
      ACCOUNTING_PERIOD_REASON_REQUIRED: 'Indica el motivo de la transición del período contable.',
      ACCOUNTING_PERIOD_IMMUTABLE: 'Las fechas y el rastro de un período contable no se editan.',
      ACCOUNTING_PERIOD_NOT_FOUND: 'Período contable no encontrado.',
      ACCOUNTING_ENTRY_REVERSAL_REQUIRED: 'Un asiento solo se marca reversado con su reverso registrado.',
      ACCOUNTING_ENTRY_REQUIRES_LINES: 'Un asiento necesita al menos dos líneas.',
      ACCOUNTING_ENTRY_NOT_BALANCED: 'El asiento no cuadra: débitos y créditos difieren.',
      ACCOUNTING_ENTRY_AMOUNT_MISMATCH: 'Las líneas del asiento no suman su importe.',
      ACCOUNTING_ACCOUNT_INACTIVE: 'La cuenta contable está inactiva.',
      ACCOUNTING_ACCOUNT_NOT_POSTABLE: 'La cuenta contable no admite líneas.',
      ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED: 'Esa cuenta la administra un subledger: solo sus hechos la mueven.',
      ACCOUNTING_ACCOUNT_HISTORY_LOCKED: 'La cuenta tiene asientos: su código, tipo y naturaleza ya no cambian.',
      ACCOUNTING_ACCOUNT_IN_USE: 'La cuenta la usa un mapeo o un rol activo.',
      ACCOUNTING_EVENT_INVALID_TRANSITION: 'El hecho contable no admite ese cambio de estado.',
      ACCOUNTING_EVENT_IMMUTABLE: 'El hecho contable no se edita.',
      // 124
      ACCOUNTING_PERIOD_ALREADY_CLOSED: 'Este período ya está cerrado.',
      ACCOUNTING_PERIOD_CLOSING: 'Este período está en proceso de cierre.',
      ACCOUNTING_PERIOD_NOT_CLOSED: 'Este período no está cerrado.',
      ACCOUNTING_SOURCE_NOT_FOUND: 'El hecho contable no tiene un hecho de negocio que lo respalde.',
      ACCOUNTING_ENTRY_PERIOD_MISMATCH: 'La fecha del asiento no pertenece a su período contable.',
      ACCOUNTING_ENTRY_REVERSAL_INVALID: 'El reverso no corresponde a su asiento original.',
      ACCOUNTING_ENTRY_ALREADY_REVERSED: 'El asiento ya fue reversado.',
      ACCOUNTING_ENTRY_NOT_FOUND: 'Asiento contable no encontrado.',
      ACCOUNTING_ENTRY_IMMUTABLE: 'Un asiento confirmado no se edita.',
      ACCOUNTING_COMPONENT_IMMUTABLE: 'El reparto de un hecho contable asentado no cambia.',
      ACCOUNTING_CONFIGURATION_IMMUTABLE: 'Un rol o mapeo contable no se edita: se retira y se crea uno nuevo.',
      ACCOUNTING_CONFIGURATION_CANNOT_BE_DELETED: 'Los roles y mapeos contables se retiran, no se borran.',
      // 138: plan de cuentas jerárquico y configuración contable
      ACCOUNTING_ACCOUNT_CANNOT_BE_DELETED: 'La cuenta tiene asientos: se desactiva, no se borra.',
      ACCOUNTING_ACCOUNT_PARENT_REQUIRED: 'Toda cuenta, salvo la raíz de su clase, tiene una cuenta padre.',
      ACCOUNTING_ACCOUNT_PARENT_NOT_FOUND: 'La cuenta padre no existe.',
      ACCOUNTING_ACCOUNT_PARENT_INVALID: 'Una cuenta no puede ser su propia cuenta padre.',
      ACCOUNTING_ACCOUNT_PARENT_POSTABLE: 'La cuenta padre es posteable: solo una cuenta agrupadora tiene subcuentas.',
      ACCOUNTING_ACCOUNT_PARENT_INACTIVE: 'La cuenta padre está inactiva.',
      ACCOUNTING_ACCOUNT_CLASS_MISMATCH: 'Una subcuenta pertenece a la misma clase que su cuenta padre.',
      ACCOUNTING_ACCOUNT_TOO_DEEP: 'El plan de cuentas admite hasta diez niveles.',
      ACCOUNTING_ACCOUNT_HAS_CHILDREN: 'La cuenta tiene subcuentas.',
      ACCOUNTING_ACCOUNT_HAS_ACTIVE_CHILDREN: 'Desactiva primero las subcuentas de esta cuenta.',
      ACCOUNTING_ACCOUNT_SYSTEM_LOCKED: 'Es una cuenta del sistema: solo su nombre, su descripción y su estado se editan.',
      ACCOUNTING_ACCOUNT_SYSTEM_INVALID: 'La cuenta no corresponde a la plantilla contable de la empresa.',
      ACCOUNTING_ACCOUNT_CURRENCY_CONFLICT: 'La restricción de moneda contradice los movimientos, mapeos o roles de la cuenta.',
      ACCOUNTING_ACCOUNT_CURRENCY_MISMATCH: 'La cuenta solo admite movimientos en su moneda.',
      ACCOUNTING_CHART_NOT_INITIALIZED: 'La contabilidad de la empresa no está inicializada.',
      ACCOUNTING_CHART_TEMPLATE_IMMUTABLE: 'Una plantilla de catálogo publicada no se edita.',
      ACCOUNTING_TEMPLATE_CODE_CONFLICT: 'Una cuenta propia ocupa un código que la plantilla necesita como grupo.',
      ACCOUNTING_TEMPLATE_PARENT_MISSING: 'Falta una cuenta padre de la plantilla en el catálogo de la empresa.',
      ACCOUNTING_PROFILE_NOT_AVAILABLE: 'Ese perfil contable todavía no tiene catálogo disponible.',
      ACCOUNTING_SETTINGS_NOT_FOUND: 'La contabilidad de la empresa no está inicializada.',
      ACCOUNTING_SETTINGS_LOCKED: 'Ese dato de la configuración contable ya no cambia.',
      ACCOUNTING_SETTINGS_CANNOT_BE_DELETED: 'La configuración contable no se borra.',
      ACCOUNTING_TIMEZONE_INVALID: 'Zona horaria desconocida.',
      // 139: diario general, asientos manuales y cierre blando
      ACCOUNTING_MANUAL_ENTRY_NOT_FOUND: 'Asiento manual no encontrado.',
      ACCOUNTING_MANUAL_ENTRY_IMMUTABLE: 'Un asiento manual asentado o anulado no cambia: se corrige con un reverso.',
      ACCOUNTING_MANUAL_ENTRY_CANNOT_BE_DELETED: 'Un asiento manual no se borra: se anula o se reversa.',
      ACCOUNTING_MANUAL_ENTRY_POSTING_REQUIRED: 'Un asiento manual solo se asienta por su flujo formal.',
      ACCOUNTING_MANUAL_ENTRY_SELF_POSTING: 'Quien preparó el asiento no lo asienta: lo asienta otra persona.',
      ACCOUNTING_OPENING_BALANCE_ACCOUNT_INVALID: 'Un saldo de apertura solo usa cuentas de activo, pasivo o patrimonio.',
      ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED: 'Ese tipo de hecho contable no se registra por este camino.',
      // 140: cartera devengada
      ACCOUNTING_COMPONENT_INVALID: 'El reparto contable no es válido para este hecho.',
      ACCOUNTING_COMPONENT_ROLE_MISMATCH: 'El reparto contable no corresponde al rol de su componente.',
      ACCOUNTING_ROLE_ACCOUNT_CLASS_MISMATCH: 'Esa cuenta no puede representar ese rol: su clase o su naturaleza no corresponden.',
      ACCOUNTING_MAPPING_ACCOUNT_CLASS_MISMATCH: 'Desembolsos y cobros mueven cartera contra caja o banco: ambas cuentas deben ser de activo.',
      ACCOUNTING_POLICY_IMMUTABLE: 'Una política contable publicada no se edita: se publica otra versión.',
      // 144: cierre anual, adopción, soportes y retención
      ACCOUNTING_FISCAL_YEAR_CLOSED: 'El ejercicio de esa fecha está cerrado: no admite asientos ni hechos contables nuevos.',
      ACCOUNTING_YEAR_CLOSE_IMMUTABLE: 'Un cierre anual no se edita ni se borra: solo se reversa.',
      ACCOUNTING_YEAR_END_ACCOUNT_INVALID: 'Las cuentas de resultado del ejercicio y resultados acumulados deben ser hojas de patrimonio activas y distintas.',
      ACCOUNTING_ADOPTION_IMMUTABLE: 'La adopción contable no admite ese cambio.',
      ACCOUNTING_ADOPTION_OFFSET_INVALID: 'La contrapartida de apertura debe ser una hoja de patrimonio activa y no controlada.',
      ACCOUNTING_ADOPTION_LINE_INVALID: 'Esa línea de apertura no es válida: solo cuentas de balance no controladas y con la adopción en borrador.',
      ACCOUNTING_ADOPTION_NOT_APPROVED: 'La apertura solo se asienta con la adopción aprobada por otra persona, en su fecha de corte.',
      ACCOUNTING_ACCOUNT_INVALID: 'La cuenta contable no es válida para esa línea.',
      ACCOUNTING_BANK_ACCOUNT_CONTROLLED: 'Esa cuenta está vinculada a un banco: solo sus hechos bancarios la mueven.',
      ACCOUNTING_BANK_SOURCE_MISMATCH: 'El hecho bancario no corresponde a la cuenta de su banco.',
      ACCOUNTING_RECORD_APPEND_ONLY: 'Ese registro contable es de solo añadir: no se edita ni se borra.',
      ACCOUNTING_RETENTION_REQUIRED: 'El registro está sujeto a conservación contable (mínimo 10 años): no se borra ni se acorta su plazo.'
    };
    const code = error.message;
    res.status(409).json({
      code,
      message: accountingGuards[code] ?? 'La contabilidad rechazó la operación.'
    });
    return;
  }
  /*
   * Cualquier otra guarda de dominio de PostgreSQL (`RAISE EXCEPTION
   * 'CÓDIGO'`): se traduce por catálogo al mismo contrato `{ code, message }`.
   * Antes caía al 500 «Ocurrió un error inesperado» y la persona no sabía
   * si reintentar, corregir o pedir ayuda.
   */
  if (pgError.code === '23514' && error instanceof Error
    && ['STATEMENT_MATCH_INVALID', 'STATEMENT_MATCH_INDEPENDENT', 'STATEMENT_MATCH_AMOUNT',
      'STATEMENT_MATCH_RESERVED', 'STATEMENT_IMPORT_SCOPE', 'STATEMENT_ISOLATION',
      'STATEMENT_TRANSACTION_EXISTS', 'STATEMENT_BANK_SCOPE', 'STATEMENT_EVIDENCE_IMMUTABLE',
      'STATEMENT_PERIOD_OVERLAP', 'STATEMENT_PERIOD_BALANCE', 'STATEMENT_ROW_INVALID',
      'STATEMENT_CLOSING_BALANCE', 'STATEMENT_RUNNING_BALANCE'].includes(error.message)) {
    res.status(409).json({ code: error.message, message: databaseGuardMessage(error.message) });
    return;
  }
  if (pgError.code === 'P0001' && error instanceof Error && isDomainGuardCode(error.message)) {
    res.status(error.message === 'BUSINESS_MOBILE_READ_ONLY' ? 403 : 409).json({
      code: error.message,
      message: databaseGuardMessage(error.message)
    });
    return;
  }
  /*
   * Guardas que nombran su regla en la restricción y explican en el mensaje
   * (067: día operativo cerrado, que rechaza desembolsos y cobros al
   * insertar). Se responde con el código de dominio que la pantalla ya
   * conoce, no con el texto crudo de la base ni con un 500.
   */
  const constraintGuards: Record<string, string> = {
    operational_day_closed_067: 'CASH_OPERATIONAL_DAY_CLOSED'
  };
  const constraintGuard = pgError.code === 'P0001' && pgError.constraint
    ? constraintGuards[pgError.constraint]
    : undefined;
  if (constraintGuard) {
    res.status(409).json({
      code: constraintGuard,
      message: databaseGuardMessage(constraintGuard)
    });
    return;
  }

  const requestId = String(res.locals.requestId ?? 'sin-id');
  const safeError = error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: 'UnknownError', message: 'Error sin tipo' };
  const startedAt = Number(res.locals.requestStartedAt);
  const auth = (req as Partial<AuthenticatedRequest>).auth;
  const diagnosticContext = (
    req as typeof req & {
      diagnosticContext?: Record<string, unknown>;
    }
  ).diagnosticContext;
  console.error(
    `[${requestId}]`,
    config.NODE_ENV === 'development'
      ? {
          ...safeError,
          endpoint: `${req.method} ${req.originalUrl.split('?')[0]}`,
          tenantId: auth?.tenantId ?? null,
          userId: auth?.userId ?? null,
          pgCode: pgError.code ?? null,
          pgRoutine: pgError.routine ?? null,
          pgSchema: pgError.schema ?? null,
          pgTable: pgError.table ?? null,
          pgColumn: pgError.column ?? null,
          durationMs: Number.isFinite(startedAt)
            ? Math.round((performance.now() - startedAt) * 100) / 100
            : null,
          diagnosticContext: diagnosticContext ?? null,
          stack: error instanceof Error ? error.stack : null
        }
      : safeError
  );
  res.status(500).json({
    message: 'Ocurrió un error inesperado.',
    requestId
  });
};

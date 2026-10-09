/**
 * Máquina de estados central de la aplicación.
 *
 * Un único catálogo declarativo de qué transiciones existen, desde qué estado,
 * con qué permiso y con qué condiciones previas. Hasta ahora cada módulo
 * aplicaba sus propias reglas correctamente, pero nadie podía responder de un
 * vistazo "¿un préstamo desembolsado puede volver a borrador?" sin leer cinco
 * servicios.
 *
 * Esto **no sustituye** las validaciones de cada módulo ni las restricciones
 * de PostgreSQL: es la capa que declara lo permitido, y las otras dos siguen
 * siendo la última palabra. Tres barreras independientes valen más que una.
 *
 * Todo es puro y sin dependencias: se prueba sin base de datos y no puede
 * discrepar de lo que la aplicación aplica porque la aplicación lo consulta.
 */

export type EntityKind =
  | 'client'
  | 'loan'
  | 'contract'
  | 'disbursement'
  | 'payment'
  | 'promise'
  | 'cash-session'
  | 'cash-difference'
  | 'operational-day'
  | 'reconciliation-finding'
  | 'background-job';

export type Transition = {
  from: string;
  to: string;
  /** Qué se está haciendo, en el lenguaje del negocio. */
  action: string;
  /** Permiso exigido. `null` cuando la ejecuta el propio sistema. */
  permission: string | null;
  /** Exige explicar por qué. */
  requiresReason?: boolean;
  /** Exige volver a autenticarse: es una operación sensible. */
  requiresReauthentication?: boolean;
  /** Condiciones que deben cumplirse antes, en lenguaje de negocio. */
  preconditions?: string[];
};

/**
 * Estados terminales: desde aquí no se sale.
 *
 * Un pago confirmado no se "descondirma" y un desembolso confirmado no vuelve
 * a pendiente. Corregirlos es emitir un movimiento nuevo que los compense,
 * nunca reescribir el que ya ocurrió.
 */
const FINAL_STATES: Record<EntityKind, string[]> = {
  client: ['REJECTED'],
  loan: ['PAID', 'REJECTED', 'CANCELED'],
  contract: ['SUPERSEDED'],
  disbursement: ['REVERSED'],
  payment: ['VOIDED'],
  promise: ['KEPT', 'BROKEN', 'CANCELED'],
  'cash-session': ['CLOSED', 'CANCELLED'],
  'cash-difference': ['RESOLVED', 'ACCEPTED'],
  'operational-day': [],
  'reconciliation-finding': ['RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE'],
  'background-job': ['SUCCEEDED', 'FAILED', 'CANCELED']
};

export const STATE_MACHINE: Record<EntityKind, Transition[]> = {
  client: [
    {
      from: 'PENDING_APPROVAL', to: 'APPROVED',
      action: 'Aprobar cliente', permission: 'clients.approve'
    },
    {
      from: 'PENDING_APPROVAL', to: 'REJECTED',
      action: 'Rechazar cliente', permission: 'clients.approve',
      requiresReason: true
    },
    {
      from: 'PENDING_APPROVAL', to: 'RETURNED_FOR_CORRECTION',
      action: 'Devolver para corrección', permission: 'clients.approve',
      requiresReason: true
    },
    {
      from: 'RETURNED_FOR_CORRECTION', to: 'PENDING_APPROVAL',
      action: 'Reenviar a aprobación', permission: 'clients.edit'
    }
  ],

  loan: [
    {
      from: 'DRAFT', to: 'PENDING_APPROVAL',
      action: 'Enviar a aprobación', permission: 'loans.create',
      preconditions: ['El cliente debe estar aprobado.']
    },
    {
      from: 'PENDING_APPROVAL', to: 'APPROVED_PENDING_DOCUMENTS',
      action: 'Aprobar préstamo', permission: 'loans.approve',
      preconditions: [
        'Se cumplen las aprobaciones mínimas de la política.',
        'Las garantías exigidas por el producto están validadas.'
      ]
    },
    {
      from: 'PENDING_APPROVAL', to: 'REJECTED',
      action: 'Rechazar préstamo', permission: 'loans.approve',
      requiresReason: true
    },
    {
      from: 'APPROVED_PENDING_DOCUMENTS', to: 'READY_FOR_DISBURSEMENT',
      action: 'Completar documentos', permission: 'loans.contracts.manage',
      preconditions: [
        'El contrato está firmado.',
        'Los documentos de identidad exigidos están cargados.'
      ]
    },
    {
      from: 'READY_FOR_DISBURSEMENT', to: 'DISBURSED',
      action: 'Desembolsar', permission: 'loans.disburse',
      preconditions: [
        'La fecha operativa no está cerrada.',
        'El desembolso lleva clave de idempotencia.'
      ]
    },
    {
      from: 'DISBURSED', to: 'ACTIVE',
      action: 'Activar tras el desembolso', permission: null
    },
    {
      from: 'ACTIVE', to: 'PAID',
      action: 'Liquidar préstamo', permission: null,
      preconditions: ['El saldo pendiente llegó a cero.']
    },
    {
      from: 'ACTIVE', to: 'DEFAULTED',
      action: 'Declarar en incumplimiento', permission: 'loans.edit',
      requiresReason: true
    },
    {
      from: 'DEFAULTED', to: 'ACTIVE',
      action: 'Rehabilitar préstamo', permission: 'loans.edit',
      requiresReason: true
    },
    {
      from: 'DRAFT', to: 'CANCELED',
      action: 'Cancelar solicitud', permission: 'loans.edit',
      requiresReason: true
    },
    {
      from: 'PENDING_APPROVAL', to: 'CANCELED',
      action: 'Cancelar solicitud', permission: 'loans.edit',
      requiresReason: true
    }
  ],

  contract: [
    {
      from: 'GENERATED', to: 'SIGNED',
      action: 'Registrar firma', permission: 'loans.contracts.manage',
      preconditions: [
        'Se registra quién firmó, cómo y cuándo.'
      ]
    },
    {
      from: 'GENERATED', to: 'SUPERSEDED',
      action: 'Sustituir por una versión nueva',
      permission: 'loans.contracts.manage', requiresReason: true
    },
    {
      from: 'SIGNED', to: 'SUPERSEDED',
      action: 'Sustituir por una versión nueva',
      permission: 'loans.contracts.manage', requiresReason: true,
      preconditions: [
        'El contrato firmado se conserva íntegro: la versión nueva no lo borra.'
      ]
    }
  ],

  disbursement: [
    {
      from: 'CONFIRMED', to: 'REVERSED',
      action: 'Revertir desembolso', permission: 'financial.disbursements.reverse',
      requiresReason: true, requiresReauthentication: true,
      preconditions: [
        'El préstamo no registra pagos posteriores.',
        'La reversión genera un movimiento compensatorio, no borra el original.'
      ]
    }
  ],

  payment: [
    {
      from: 'CONFIRMED', to: 'VOIDED',
      action: 'Anular pago', permission: 'payments.void',
      requiresReason: true,
      preconditions: [
        'La anulación genera un reverso compensatorio; el pago original y su '
        + 'recibo se conservan.'
      ]
    }
  ],

  promise: [
    {
      from: 'OPEN', to: 'KEPT',
      action: 'Marcar promesa cumplida', permission: 'collections.create'
    },
    {
      from: 'OPEN', to: 'BROKEN',
      action: 'Marcar promesa incumplida', permission: 'collections.create'
    },
    {
      from: 'OPEN', to: 'CANCELED',
      action: 'Cancelar promesa', permission: 'collections.create',
      requiresReason: true
    }
  ],

  'cash-session': [
    {
      from: 'OPEN', to: 'SUBMITTED',
      action: 'Enviar cuadre', permission: 'cash.sessions.operate',
      preconditions: ['Se declaró el efectivo contado.']
    },
    {
      from: 'SUBMITTED', to: 'UNDER_REVIEW',
      action: 'Tomar para revisión', permission: 'cash.sessions.review'
    },
    {
      from: 'UNDER_REVIEW', to: 'APPROVED',
      action: 'Aprobar cuadre', permission: 'cash.sessions.approve',
      requiresReason: true
    },
    {
      from: 'UNDER_REVIEW', to: 'REJECTED',
      action: 'Rechazar cuadre', permission: 'cash.sessions.approve',
      requiresReason: true
    },
    {
      from: 'REJECTED', to: 'REOPENED',
      action: 'Reabrir para corregir', permission: 'cash.sessions.reopen',
      requiresReason: true
    },
    {
      from: 'REOPENED', to: 'SUBMITTED',
      action: 'Reenviar cuadre', permission: 'cash.sessions.operate'
    },
    {
      from: 'APPROVED', to: 'CLOSED',
      action: 'Cerrar jornada', permission: 'cash.sessions.approve'
    }
  ],

  'cash-difference': [
    {
      from: 'PENDING_EXPLANATION', to: 'EXPLAINED',
      action: 'Explicar diferencia', permission: 'cash.differences.review',
      requiresReason: true
    },
    {
      from: 'EXPLAINED', to: 'RESOLVED',
      action: 'Resolver diferencia', permission: 'cash.differences.close',
      requiresReason: true
    },
    {
      from: 'EXPLAINED', to: 'ACCEPTED',
      action: 'Aceptar diferencia como pérdida',
      permission: 'cash.differences.approve', requiresReason: true
    }
  ],

  'operational-day': [
    {
      from: 'OPEN', to: 'CLOSED',
      action: 'Cerrar fecha operativa', permission: 'operational-day.close',
      preconditions: [
        'Los pendientes de la fecha se resolvieron, o se cierra dejando '
        + 'constancia expresa de ellos.'
      ]
    },
    {
      from: 'CLOSED', to: 'REOPENED',
      action: 'Reabrir fecha operativa', permission: 'operational-day.reopen',
      /*
       * Permiso propio, motivo y auditoría, sin reautenticación: es la
       * política del módulo (CONCILIACION_Y_CIERRE, manual operativo) y la
       * misma que la reapertura de un período contable (D-018).
       */
      requiresReason: true
    }
  ],

  'reconciliation-finding': [
    {
      from: 'PENDING_REVIEW', to: 'UNDER_REVIEW',
      action: 'Tomar para revisión', permission: 'reconciliation.review'
    },
    {
      from: 'PENDING_REVIEW', to: 'FALSE_POSITIVE',
      action: 'Descartar como falso positivo',
      permission: 'reconciliation.review', requiresReason: true
    },
    {
      from: 'UNDER_REVIEW', to: 'RESOLVED',
      action: 'Resolver inconsistencia', permission: 'reconciliation.review',
      requiresReason: true,
      preconditions: [
        'Se indica el reverso o movimiento compensatorio que la corrigió.'
      ]
    },
    {
      from: 'UNDER_REVIEW', to: 'ACCEPTED',
      action: 'Aceptar la diferencia', permission: 'reconciliation.review',
      requiresReason: true
    },
    {
      from: 'UNDER_REVIEW', to: 'FALSE_POSITIVE',
      action: 'Descartar como falso positivo',
      permission: 'reconciliation.review', requiresReason: true
    }
  ],

  'background-job': [
    { from: 'PENDING', to: 'RUNNING', action: 'Tomar trabajo', permission: null },
    { from: 'RUNNING', to: 'SUCCEEDED', action: 'Completar', permission: null },
    { from: 'RUNNING', to: 'FAILED', action: 'Agotar reintentos', permission: null },
    { from: 'RUNNING', to: 'PENDING', action: 'Reintentar más tarde', permission: null },
    {
      from: 'PENDING', to: 'CANCELED',
      action: 'Cancelar trabajo', permission: 'organization.manage'
    }
  ]
};

export type TransitionCheck =
  | { allowed: true; transition: Transition }
  | { allowed: false; code: string; message: string };

/**
 * ¿Se puede pasar de un estado a otro?
 *
 * Devuelve la transición cuando existe, y un motivo en lenguaje de negocio
 * cuando no. Los mensajes son los que ve el usuario: nunca nombres de tabla
 * ni de restricción.
 */
export function canTransition(
  kind: EntityKind,
  from: string,
  to: string
): TransitionCheck {
  if (from === to) {
    return {
      allowed: false,
      code: 'ALREADY_IN_STATE',
      message: 'El registro ya se encuentra en ese estado.'
    };
  }
  if (FINAL_STATES[kind].includes(from)) {
    return {
      allowed: false,
      code: 'FINAL_STATE',
      message: `«${from}» es un estado definitivo: para corregirlo hay que `
        + 'registrar un movimiento compensatorio, no modificar el original.'
    };
  }
  const transition = STATE_MACHINE[kind].find(
    (item) => item.from === from && item.to === to
  );
  if (!transition) {
    return {
      allowed: false,
      code: 'INVALID_TRANSITION',
      message: `No existe forma de pasar de «${from}» a «${to}».`
    };
  }
  return { allowed: true, transition };
}

/** Transiciones posibles desde un estado. Alimenta los botones de la ficha. */
export function availableTransitions(
  kind: EntityKind,
  from: string
): Transition[] {
  if (FINAL_STATES[kind].includes(from)) return [];
  return STATE_MACHINE[kind].filter((item) => item.from === from);
}

export function isFinalState(kind: EntityKind, state: string): boolean {
  return FINAL_STATES[kind].includes(state);
}

/** Todos los estados que menciona el catálogo de una entidad. */
export function knownStates(kind: EntityKind): string[] {
  const states = new Set<string>();
  for (const transition of STATE_MACHINE[kind]) {
    states.add(transition.from);
    states.add(transition.to);
  }
  for (const state of FINAL_STATES[kind]) states.add(state);
  return [...states].sort();
}

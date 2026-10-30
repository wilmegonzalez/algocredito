/**
 * Reglas del asistente de configuración y del checklist de producción.
 *
 * Función pura: recibe el estado real de la empresa y devuelve la lista de
 * requisitos con su estado. No consulta la base ni depende de Express, así
 * que las pruebas la ejercitan directamente sin Postgres.
 *
 * Principio rector: un módulo que la empresa deshabilitó explícitamente no
 * bloquea la salida a producción. Una empresa pequeña con SMTP apagado y
 * Caja apagada debe poder llegar a LISTA_PARA_PRODUCCION.
 */

export type ReadinessSeverity = 'REQUIRED' | 'RECOMMENDED';
export type ReadinessStatus = 'OK' | 'PENDING' | 'NOT_APPLICABLE';

export interface ReadinessItem {
  key: string;
  group: string;
  label: string;
  detail: string;
  severity: ReadinessSeverity;
  status: ReadinessStatus;
  /** Ruta del frontend donde se resuelve el pendiente, si aplica. */
  action?: string;
}

export type ReadinessStage =
  | 'CONFIGURACION_PENDIENTE'
  | 'LISTA_PARA_PRUEBAS'
  | 'LISTA_PARA_PRODUCCION';

export interface TenantReadinessState {
  operatorSetupReady?: boolean;
  name?: string | null;
  legalName?: string | null;
  taxId?: string | null;
  taxIdType?: string | null;
  /** PERSON (prestamista particular) o COMPANY (empresa u organización). */
  entityType?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  address?: string | null;
  province?: string | null;
  municipality?: string | null;
  cashModuleEnabled?: boolean | null;
  emailEnabled?: boolean | null;
  setupCompletedAt?: Date | string | null;
  accessDays?: number[] | null;
  requireMfaForAllUsers?: boolean | null;
  activeBranches?: number;
  activeMainBranches?: number;
  activeOwners?: number;
  activeMembers?: number;
  ownersWithMfa?: number;
  roles?: number;
  activeLoanProducts?: number;
  activePaymentMethods?: number;
  activeContractTemplates?: number;
  activeCashRegisters?: number;
  activeCashierAssignments?: number;
  activeOfficerAssignments?: number;
  vaults?: number;
  activeDenominations?: number;
  emailSettingsRows?: number;
  emailLastTestOk?: boolean | null;
}

export interface InfrastructureState {
  /** Versión del esquema aplicada frente a la esperada por esta release. */
  schemaVersion: number;
  expectedSchemaVersion: number;
  rlsForcedTables: number;
  rlsExpectedTables: number;
  httpsEnforced: boolean;
  clamavEnabled: boolean;
  backupConfigured: boolean;
  /** Última copia verificada; null si nunca se ha respaldado. */
  lastBackupAt: string | null;
  restoreTested: boolean;
}

function present(value: unknown): boolean {
  return typeof value === 'string'
    ? value.trim().length > 0
    : value !== null && value !== undefined;
}

function flag(condition: boolean): ReadinessStatus {
  return condition ? 'OK' : 'PENDING';
}

/**
 * Requisitos de configuración inicial de la empresa. Es lo que el asistente
 * muestra: qué falta para poder empezar a operar.
 */
export function setupChecklist(state: TenantReadinessState): ReadinessItem[] {
  const cashEnabled = state.cashModuleEnabled === true;
  const emailEnabled = state.emailEnabled === true;

  return [
    {
      key: 'company.identity',
      group: 'Empresa',
      label: 'Datos de la empresa',
      detail: 'Nombre comercial, razón social y dirección completos.',
      severity: 'REQUIRED',
      status: flag(
        present(state.name) && present(state.legalName) && present(state.address)
      ),
      action: '/configuracion/empresa'
    },
    {
      key: 'company.operator',
      group: 'Empresa',
      label: 'Institución operadora',
      detail: 'Si otra institución operará, su vinculación debe estar aprobada y vigente antes de iniciar operaciones. El propietario gestiona la solicitud; configurar Ahorro es opcional.',
      severity: 'REQUIRED',
      status: flag(state.operatorSetupReady !== false),
      action: '/configuracion/cuentas'
    },
    {
      key: 'company.taxId',
      group: 'Empresa',
      /*
       * Recomendada, nunca obligatoria.
       *
       * El producto sirve por igual a una financiera constituida y a quien
       * presta por su cuenta. Prestar dinero no exige estar inscrito para que
       * el sistema pueda llevar la cuenta, así que exigir el RNC dejaba fuera
       * a los particulares sin ninguna razón operativa.
       *
       * Sigue apareciendo en el checklist porque a una empresa formal le
       * conviene tenerla, pero ya no impide declarar la instalación lista.
       */
      label: state.entityType === 'PERSON'
        ? 'Identificación fiscal (opcional)'
        : 'RNC de la empresa (recomendado)',
      detail: state.entityType === 'PERSON'
        ? 'Si prestas como particular no necesitas RNC. Puedes registrar tu '
          + 'cédula si tus documentos la requieren.'
        : 'Se comprueba el dígito verificador de la DGII o la JCE con un '
          + 'cálculo local; no se consulta ningún servicio externo.',
      severity: 'RECOMMENDED',
      status: flag(present(state.taxId) && present(state.taxIdType)),
      action: '/configuracion/empresa'
    },
    {
      key: 'company.contact',
      group: 'Empresa',
      label: 'Teléfono y correo de contacto',
      detail: 'Teléfono dominicano válido y correo de la empresa.',
      severity: 'REQUIRED',
      status: flag(present(state.contactPhone) && present(state.contactEmail)),
      action: '/configuracion/empresa'
    },
    {
      key: 'company.location',
      group: 'Empresa',
      label: 'Provincia y municipio',
      detail: 'Ubicación que aparece en contratos, recibos y reportes.',
      severity: 'REQUIRED',
      status: flag(present(state.province) && present(state.municipality)),
      action: '/configuracion/empresa'
    },
    {
      key: 'company.businessHours',
      group: 'Empresa',
      label: 'Días y horarios laborales',
      detail: 'Al menos un día laborable configurado.',
      severity: 'RECOMMENDED',
      status: flag((state.accessDays?.length ?? 0) > 0),
      action: '/configuracion/empresa'
    },
    {
      key: 'branch.main',
      group: 'Sucursales',
      label: 'Sucursal principal activa',
      detail: 'Toda operación se registra contra una sucursal.',
      severity: 'REQUIRED',
      status: flag((state.activeMainBranches ?? 0) >= 1),
      action: '/configuracion/sucursales'
    },
    {
      key: 'security.owner',
      group: 'Seguridad',
      label: 'Propietario activo',
      detail: 'Una empresa siempre debe tener un propietario habilitado.',
      severity: 'REQUIRED',
      status: flag((state.activeOwners ?? 0) >= 1),
      action: '/usuarios'
    },
    {
      key: 'security.users',
      group: 'Seguridad',
      label: 'Usuarios creados',
      detail: 'Al menos un usuario activo para operar.',
      severity: 'REQUIRED',
      status: flag((state.activeMembers ?? 0) >= 1),
      action: '/usuarios'
    },
    {
      key: 'security.roles',
      group: 'Seguridad',
      label: 'Roles y permisos',
      detail: 'Roles definidos con el privilegio mínimo necesario.',
      severity: 'REQUIRED',
      status: flag((state.roles ?? 0) >= 1),
      action: '/roles'
    },
    {
      key: 'security.ownerMfa',
      group: 'Seguridad',
      label: 'MFA del propietario',
      detail: 'Segundo factor activo en el perfil con más privilegios.',
      severity: 'REQUIRED',
      status: flag((state.ownersWithMfa ?? 0) >= 1),
      action: '/perfil'
    },
    {
      key: 'loans.products',
      group: 'Préstamos',
      label: 'Productos de préstamo',
      detail: 'Al menos un producto activo con monto, plazo y tasa.',
      severity: 'REQUIRED',
      status: flag((state.activeLoanProducts ?? 0) >= 1),
      action: '/productos-prestamo'
    },
    {
      key: 'loans.approvalPolicy',
      group: 'Préstamos',
      label: 'Política de aprobación',
      detail: 'Reglas de aprobación y desembolso definidas.',
      severity: 'REQUIRED',
      // La política siempre existe con valores por defecto; se considera
      // resuelta en cuanto la empresa guardó su configuración inicial.
      status: flag(present(state.setupCompletedAt) || (state.roles ?? 0) >= 1),
      action: '/configuracion/empresa'
    },
    {
      key: 'payments.methods',
      group: 'Pagos',
      label: 'Métodos de pago',
      detail: 'Al menos un método de pago habilitado.',
      severity: 'REQUIRED',
      status: flag((state.activePaymentMethods ?? 0) >= 1),
      action: '/caja'
    },
    {
      key: 'documents.contractTemplate',
      group: 'Documentos',
      label: 'Plantilla de contrato',
      detail: 'La empresa debe aprobar sus propios textos legales.',
      severity: 'REQUIRED',
      status: flag((state.activeContractTemplates ?? 0) >= 1),
      action: '/productos-prestamo'
    },
    {
      key: 'documents.receiptNumbering',
      group: 'Documentos',
      label: 'Numeración de recibos',
      detail: 'Secuencia de recibos generada por el backend.',
      severity: 'REQUIRED',
      // La secuencia de recibos es autoritativa del backend y siempre existe.
      status: 'OK'
    },
    {
      key: 'documents.requirements',
      group: 'Documentos',
      label: 'Documentos obligatorios',
      detail: 'Requisitos documentales exigidos antes del desembolso.',
      severity: 'RECOMMENDED',
      status: flag((state.activeLoanProducts ?? 0) >= 1),
      action: '/productos-prestamo'
    },
    // --- Módulos opcionales -------------------------------------------------
    {
      key: 'email.configured',
      group: 'Correo',
      label: 'Correo saliente configurado',
      detail: emailEnabled
        ? 'SMTP habilitado: exige host, puerto, remitente y prueba de envío.'
        : 'Correo deshabilitado por la empresa; no bloquea la operación.',
      severity: 'REQUIRED',
      status: !emailEnabled
        ? 'NOT_APPLICABLE'
        : flag((state.emailSettingsRows ?? 0) >= 1 && state.emailLastTestOk === true),
      action: '/configuracion/empresa'
    },
    {
      key: 'cash.registers',
      group: 'Caja',
      label: 'Cajas registradas',
      detail: cashEnabled
        ? 'Al menos una caja activa para abrir jornadas.'
        : 'Módulo de Caja deshabilitado; se opera con Pagos manuales.',
      severity: 'REQUIRED',
      status: !cashEnabled
        ? 'NOT_APPLICABLE'
        : flag((state.activeCashRegisters ?? 0) >= 1),
      action: '/caja'
    },
    {
      key: 'cash.vault',
      group: 'Caja',
      label: 'Bóveda de sucursal',
      detail: cashEnabled
        ? 'La bóveda respalda los fondos entregados a oficiales y cajeros.'
        : 'Módulo de Caja deshabilitado; no se requiere bóveda.',
      severity: 'REQUIRED',
      status: !cashEnabled ? 'NOT_APPLICABLE' : flag((state.vaults ?? 0) >= 1),
      action: '/caja'
    },
    {
      key: 'cash.operationalProfiles',
      group: 'Caja',
      label: 'Oficial de caja y cajero asignados',
      detail: cashEnabled
        ? 'El oficial entrega el fondo; el cajero opera la caja.'
        : 'Módulo de Caja deshabilitado; no se requieren perfiles operativos.',
      severity: 'REQUIRED',
      status: !cashEnabled
        ? 'NOT_APPLICABLE'
        : flag(
          (state.activeOfficerAssignments ?? 0) >= 1
          && (state.activeCashierAssignments ?? 0) >= 1
        ),
      action: '/caja'
    },
    {
      key: 'cash.denominations',
      group: 'Caja',
      label: 'Denominaciones de la moneda',
      detail: cashEnabled
        ? 'Billetes y monedas para el conteo físico.'
        : 'Módulo de Caja deshabilitado; no se cuentan denominaciones.',
      severity: 'REQUIRED',
      status: !cashEnabled
        ? 'NOT_APPLICABLE'
        : flag((state.activeDenominations ?? 0) >= 1),
      action: '/caja'
    }
  ];
}

/**
 * Checklist de salida a producción: suma la configuración de la empresa y el
 * estado de la infraestructura (esquema, RLS, HTTPS, ClamAV, respaldos).
 */
export function productionChecklist(
  state: TenantReadinessState,
  infrastructure: InfrastructureState
): ReadinessItem[] {
  return [
    ...setupChecklist(state),
    {
      key: 'infra.schemaVersion',
      group: 'Infraestructura',
      label: 'Base de datos en la versión correcta',
      detail: `Esquema ${infrastructure.schemaVersion} de `
        + `${infrastructure.expectedSchemaVersion} esperado.`,
      severity: 'REQUIRED',
      status: flag(
        infrastructure.schemaVersion >= infrastructure.expectedSchemaVersion
      )
    },
    {
      key: 'infra.rls',
      group: 'Infraestructura',
      label: 'RLS activa y forzada',
      detail: `${infrastructure.rlsForcedTables} de `
        + `${infrastructure.rlsExpectedTables} tablas sensibles protegidas.`,
      severity: 'REQUIRED',
      status: flag(
        infrastructure.rlsExpectedTables > 0
        && infrastructure.rlsForcedTables >= infrastructure.rlsExpectedTables
      )
    },
    {
      key: 'infra.https',
      group: 'Infraestructura',
      label: 'HTTPS obligatorio',
      detail: 'Certificado válido y redirección de HTTP a HTTPS.',
      severity: 'REQUIRED',
      status: flag(infrastructure.httpsEnforced)
    },
    {
      key: 'infra.clamav',
      group: 'Infraestructura',
      label: 'ClamAV funcional',
      detail: 'Los documentos se analizan antes de almacenarse.',
      severity: 'REQUIRED',
      status: flag(infrastructure.clamavEnabled)
    },
    {
      key: 'infra.backup',
      group: 'Continuidad',
      label: 'Respaldo automático configurado',
      detail: infrastructure.lastBackupAt
        ? `Última copia: ${infrastructure.lastBackupAt}.`
        : 'Sin copias registradas.',
      severity: 'REQUIRED',
      status: flag(
        infrastructure.backupConfigured && Boolean(infrastructure.lastBackupAt)
      )
    },
    {
      key: 'infra.restoreTested',
      group: 'Continuidad',
      label: 'Restauración probada',
      detail: 'Un respaldo sin restauración probada no es un respaldo.',
      severity: 'REQUIRED',
      status: flag(infrastructure.restoreTested)
    }
  ];
}

/**
 * Etapa alcanzada. Un requisito NOT_APPLICABLE (módulo deshabilitado por la
 * empresa) nunca cuenta como pendiente.
 */
export function readinessStage(items: readonly ReadinessItem[]): ReadinessStage {
  const pendingRequired = items.filter(
    (item) => item.severity === 'REQUIRED' && item.status === 'PENDING'
  );
  if (pendingRequired.length === 0) return 'LISTA_PARA_PRODUCCION';

  // "Lista para pruebas" es poder registrar un cliente, un préstamo y un
  // pago: empresa identificada, sucursal, propietario, producto y método.
  const testingKeys = [
    'company.identity', 'branch.main', 'security.owner', 'security.users',
    'loans.products', 'payments.methods'
  ];
  const blockedForTesting = pendingRequired.some(
    (item) => testingKeys.includes(item.key)
  );
  return blockedForTesting ? 'CONFIGURACION_PENDIENTE' : 'LISTA_PARA_PRUEBAS';
}

export function readinessSummary(items: readonly ReadinessItem[]) {
  return {
    stage: readinessStage(items),
    total: items.length,
    ok: items.filter((item) => item.status === 'OK').length,
    pending: items.filter((item) => item.status === 'PENDING').length,
    notApplicable: items.filter((item) => item.status === 'NOT_APPLICABLE').length,
    pendingRequired: items.filter(
      (item) => item.severity === 'REQUIRED' && item.status === 'PENDING'
    ).length
  };
}

import type { PoolClient } from 'pg';

export const PERMISSION_CATALOG = [
  {
    group: 'Panel',
    permissions: [
      { key: 'dashboard.view', label: 'Ver resumen e indicadores' }
    ]
  },
  {
    group: 'Clientes',
    permissions: [
      { key: 'clients.view', label: 'Consultar el directorio y expedientes de clientes' },
      { key: 'clients.scope.own', label: 'Alcance de clientes: titularidad asignada' },
      { key: 'clients.scope.portfolio', label: 'Alcance de clientes: cartera y préstamos asignados' },
      { key: 'clients.scope.branches', label: 'Alcance de clientes: sucursales autorizadas' },
      { key: 'clients.scope.institution', label: 'Alcance de clientes: toda la institución' },
      { key: 'clients.scope.legacy', label: 'Alcance de clientes conservado del esquema anterior' },
      { key: 'clients.sensitive.view', label: 'Consultar identificación y datos personales de clientes' },
      { key: 'clients.export', label: 'Exportar el directorio de clientes' },
      { key: 'clients.create', label: 'Crear clientes' },
      { key: 'clients.edit', label: 'Editar clientes' },
      { key: 'clients.income.view', label: 'Consultar sueldos de clientes y socios' },
      { key: 'clients.income.edit', label: 'Registrar sueldos de clientes y socios' },
      { key: 'clients.approve', label: 'Aprobar, rechazar y devolver clientes' },
      { key: 'clients.reopen', label: 'Reabrir solicitudes de clientes rechazados' },
      { key: 'clients.archive', label: 'Archivar y restaurar clientes rechazados' },
      { key: 'clients.anonymize', label: 'Anonimizar clientes elegibles' },
      { key: 'clients.purge', label: 'Eliminar definitivamente clientes elegibles' },
      { key: 'clients.assign', label: 'Asignar cartera a un Oficial de negocios' },
      { key: 'clients.documents.view', label: 'Consultar documentos de identidad' },
      { key: 'clients.documents.upload', label: 'Cargar y reemplazar documentos de identidad' },
      // 160: el perfil de cumplimiento se prepara y lo revisa otra persona.
      { key: 'clients.compliance.view', label: 'Consultar perfiles de cumplimiento' },
      { key: 'clients.compliance.edit', label: 'Preparar perfiles de cumplimiento' },
      { key: 'clients.compliance.review', label: 'Revisar perfiles de cumplimiento' },
      // K1: expediente de clientes empresa; lo prepara una persona y lo aprueba otra.
      { key: 'clients.company.manage', label: 'Preparar el expediente de clientes empresa' },
      { key: 'clients.company.review', label: 'Aprobar el perfil societario, los poderes y los beneficiarios finales de clientes empresa' },
      // K2: documento y domicilio completos de representantes, socios y beneficiarios finales.
      { key: 'clients.related.view', label: 'Consultar los datos completos de personas relacionadas con clientes empresa' },
      { key: 'portfolio.assigned', label: 'Limitar acceso a la cartera asignada' },
      // Poder asignar cartera y ser elegible para recibirla son cosas
      // distintas: estos permisos gobiernan lo primero. La elegibilidad la
      // decide el perfil operativo de Oficial de negocios, nunca un permiso.
      { key: 'portfolio.officers.view', label: 'Consultar Oficiales de negocios y el historial de responsables' },
      { key: 'portfolio.officers.manage', label: 'Nombrar y retirar Oficiales de negocios' },
      { key: 'portfolio.officers.transfer', label: 'Transferir cartera entre Oficiales de negocios' }
    ]
  },
  {
    group: 'Clientes · Búsqueda operativa',
    permissions: [
      { key: 'clients.lookup', label: 'Localizar por código exacto de cliente' },
      { key: 'clients.lookup.identifiers', label: 'Localizar por cédula, RNC, préstamo o cuenta exactos' },
      { key: 'clients.lookup.name', label: 'Localizar por el inicio del nombre de un cliente' }
    ]
  },
  {
    group: 'Préstamos',
    permissions: [
      { key: 'loan-products.view', label: 'Ver productos de préstamo' },
      { key: 'loan-products.manage', label: 'Administrar productos de préstamo' },
      { key: 'loans.view', label: 'Ver préstamos y cuotas' },
      { key: 'loans.create', label: 'Registrar préstamos' },
      { key: 'loans.edit', label: 'Modificar préstamos no desembolsados' },
      { key: 'loans.approve', label: 'Aprobar o rechazar préstamos' },
      { key: 'loans.contracts.view', label: 'Ver contratos de préstamos' },
      { key: 'loans.contracts.manage', label: 'Generar, versionar y firmar contratos' },
      { key: 'loans.contracts.archive', label: 'Archivar contratos y documentos legales' },
      { key: 'loans.disburse', label: 'Confirmar desembolsos' },
      {
        key: 'loans.interest-rate.override',
        label: 'Pactar una tasa fuera del rango del producto'
      },
      {
        key: 'loans.interest-rate.change',
        label: 'Cambiar la tasa de un préstamo ya desembolsado'
      },
      { key: 'loans.audit.view', label: 'Ver auditoría específica del préstamo' }
    ]
  },
  {
    group: 'Garantías',
    permissions: [
      { key: 'guarantees.view', label: 'Consultar garantes y garantías' },
      { key: 'guarantees.create', label: 'Registrar garantes y garantías' },
      { key: 'guarantees.validate', label: 'Validar garantes y garantías' },
      { key: 'guarantees.archive', label: 'Archivar garantes, garantías y documentos' }
    ]
  },
  {
    group: 'Cobranza',
    permissions: [
      { key: 'collections.view', label: 'Ver mora y gestiones de cobranza' },
      { key: 'collections.create', label: 'Registrar gestiones y promesas' },
      {
        key: 'collections.late-fee.waive',
        label: 'Condonar mora de cuotas vencidas'
      },
      { key: 'portfolio.segments.view', label: 'Consultar y previsualizar segmentos de cartera' },
      { key: 'portfolio.segments.manage', label: 'Crear y modificar segmentos de cartera' },
      { key: 'portfolio.targets.manage', label: 'Administrar equipos, sucursales, rutas y campañas' },
      { key: 'portfolio.assign', label: 'Asignar y reasignar cartera' },
      { key: 'portfolio.export', label: 'Exportar selecciones de cartera' },
      { key: 'collection-goals.view', label: 'Consultar metas mensuales autorizadas' },
      { key: 'collection-goals.manage', label: 'Crear, modificar y cerrar metas mensuales' }
    ]
  },
  {
    group: 'Reestructuración',
    permissions: [
      { key: 'workouts.view', label: 'Ver reestructuraciones y refinanciamientos' },
      { key: 'workouts.create', label: 'Solicitar reestructuración o refinanciamiento' },
      { key: 'workouts.approve', label: 'Aprobar operaciones de reestructuración' },
      { key: 'workouts.apply', label: 'Aplicar operaciones aprobadas' },
      { key: 'financial.disbursements.reverse', label: 'Revertir desembolsos confirmados' }
    ]
  },
  {
    group: 'Pagos',
    permissions: [
      { key: 'payments.view', label: 'Ver pagos y recibos' },
      { key: 'payments.create', label: 'Registrar pagos' },
      { key: 'payments.void', label: 'Anular el último pago confirmado' }
    ]
  },
  {
    group: 'Caja y conciliación',
    permissions: [
      { key: 'cash.view', label: 'Consultar cajas y jornadas autorizadas' },
      { key: 'cash.registers.manage', label: 'Administrar cajas y políticas de conciliación' },
      { key: 'cash.cashiers.manage', label: 'Asignar y habilitar cajeros por sucursal y caja' },
      { key: 'cash.officers.manage', label: 'Asignar y habilitar oficiales de caja por sucursal y bóveda' },
      { key: 'cash.dualprofile.override', label: 'Autorizar excepción de perfil dual cajero y oficial de caja' },
      { key: 'cash.limits.manage', label: 'Configurar límites operativos de caja por alcance, moneda y operación' },
      { key: 'cash.limits.approve-exception', label: 'Aprobar o rechazar excepciones a los límites operativos de caja' },
      { key: 'cash.transfers.request', label: 'Solicitar transferencias de efectivo entre bóveda, oficial y cajero' },
      { key: 'cash.transfers.approve', label: 'Aprobar o rechazar transferencias de efectivo' },
      { key: 'cash.transfers.view-all', label: 'Consultar todas las transferencias de efectivo de la sucursal' },
      { key: 'cash.transfers.extraordinary', label: 'Autorizar transferencias extraordinarias de efectivo' },
      { key: 'cash.audits.request', label: 'Solicitar arqueos sorpresa de cajeros, oficiales y bóvedas' },
      { key: 'cash.audits.declare', label: 'Declarar el conteo físico de un arqueo' },
      { key: 'cash.audits.resolve', label: 'Resolver un arqueo como aprobado, observado o escalado' },
      { key: 'cash.differences.review', label: 'Revisar, justificar y decidir sobrantes y faltantes de caja' },
      { key: 'cash.differences.approve', label: 'Aprobar adicionalmente sobrantes y faltantes por encima del monto configurado' },
      { key: 'cash.differences.close', label: 'Cerrar sobrantes y faltantes generando el registro compensatorio' },
      { key: 'cash.differences.tolerance.manage', label: 'Configurar límites de tolerancia y montos de aprobación adicional' },
      { key: 'cash.legacy.regularize', label: 'Reconocer el efectivo histórico anterior al módulo de Caja' },
      { key: 'cash.sessions.open', label: 'Abrir jornadas de caja' },
      { key: 'cash.sessions.fund', label: 'Entregar o asignar el fondo inicial y fondos adicionales a un cajero' },
      { key: 'cash.sessions.operate', label: 'Operar y enviar jornadas' },
      { key: 'cash.sessions.review', label: 'Revisar cierres de caja' },
      { key: 'cash.sessions.approve', label: 'Aprobar o rechazar cierres de caja' },
      { key: 'cash.sessions.reopen', label: 'Reabrir jornadas de caja' },
      { key: 'cash.movements.create', label: 'Registrar movimientos autorizados de caja' },
      { key: 'cash.movements.reverse', label: 'Revertir movimientos de caja' },
      { key: 'cash.reports.view', label: 'Consultar reportes y resumen diario de caja' },
      { key: 'cash.reconciliation.bypass', label: 'Registrar cobros sin jornada obligatoria' },
      { key: 'cash.reconciliation.approve-exception', label: 'Aprobar diferencias como excepción' },
      { key: 'cash.vault.manage', label: 'Administrar la bóveda de sucursal y la política de custodia' },
      { key: 'cash.custody.open', label: 'Abrir la custodia operativa del oficial de caja' },
      { key: 'cash.custody.review', label: 'Revisar el cierre de custodia del oficial de caja' },
      { key: 'cash.custody.approve', label: 'Aprobar o rechazar el cierre de custodia del oficial de caja' },
      { key: 'cash.custody.reopen', label: 'Reabrir la custodia del oficial de caja' }
    ]
  },
  {
    group: 'Contabilidad',
    permissions: [
      { key: 'accounting.view', label: 'Consultar configuración contable, plan de cuentas, asientos, reportes y conciliación' },
      { key: 'accounting.settings.manage', label: 'Administrar la configuración contable de la empresa' },
      { key: 'accounting.accounts.manage', label: 'Administrar el plan de cuentas' },
      { key: 'accounting.mappings.manage', label: 'Configurar el mapeo entre tipos de operación y cuentas' },
      { key: 'accounting.period.manage', label: 'Cerrar y cerrar en blando períodos contables, y registrar la conciliación contable' },
      { key: 'accounting.period.reopen', label: 'Reabrir un período contable cerrado (excepcional, con motivo y auditoría)' },
      { key: 'accounting.year_close', label: 'Configurar y ejecutar o revertir el cierre anual del ejercicio' },
      { key: 'accounting.adoption.prepare', label: 'Preparar la adopción de la contabilidad (saldos iniciales o reconstrucción)' },
      { key: 'accounting.adoption.approve', label: 'Aprobar y ejecutar la adopción preparada por otra persona' },
      { key: 'accounting.retention.manage', label: 'Configurar la política de conservación de registros contables' },
      { key: 'accounting.journal.create', label: 'Preparar asientos manuales y saldos de apertura (borradores)' },
      { key: 'accounting.journal.post', label: 'Asentar y reversar asientos manuales preparados por otra persona' },
      { key: 'accounting.accrual.run', label: 'Ejecutar el devengo contable de la cartera' },
      { key: 'accounting.provision.manage', label: 'Definir la política de provisión y ejecutar provisiones de cartera' },
      { key: 'accounting.charge_off.request', label: 'Solicitar el castigo contable de un préstamo' },
      { key: 'accounting.charge_off.approve', label: 'Aplicar o rechazar castigos solicitados por otra persona' },
      { key: 'accounting.unmapped.resolve', label: 'Reprocesar operaciones que quedaron sin cuenta configurada' },
      { key: 'accounting.export', label: 'Exportar asientos y estados financieros' }
    ]
  },
  {
    group: 'Fiscal',
    permissions: [
      { key: 'fiscal.view', label: 'Consultar perfil tributario, comprobantes fiscales, formatos DGII, IR-2 y conciliaciones fiscales' },
      { key: 'fiscal.manage', label: 'Configurar perfil tributario, códigos, secuencias NCF, mapeos del IR-2 y ajustes fiscales' },
      { key: 'fiscal.documents.issue', label: 'Emitir comprobantes fiscales y registrar los de proveedores' },
      { key: 'fiscal.documents.void', label: 'Anular comprobantes fiscales y números NCF' },
      { key: 'fiscal.reports.export', label: 'Exportar formatos 606, 607, 608, 609 e IR-2 y registrar su presentación' }
    ]
  },
  {
    group: 'Agenda',
    permissions: [
      { key: 'agenda.view', label: 'Consultar agenda operativa' },
      { key: 'agenda.create', label: 'Crear tareas y recordatorios' },
      { key: 'agenda.edit', label: 'Editar y reprogramar tareas' },
      { key: 'agenda.complete', label: 'Completar tareas' },
      { key: 'agenda.assign', label: 'Asignar tareas a otros usuarios' }
    ]
  },
  {
    group: 'Notificaciones y reportes',
    permissions: [
      { key: 'notifications.view', label: 'Consultar notificaciones propias' },
      { key: 'notifications.manage', label: 'Configurar eventos y destinatarios' },
      { key: 'reports.view', label: 'Consultar reportes operativos y financieros' },
      { key: 'reports.export', label: 'Exportar reportes en PDF y CSV' },
      { key: 'sensitive.export', label: 'Incluir datos personales sin enmascarar en las exportaciones' }
    ]
  },
  {
    group: 'Conciliación y cierre operativo',
    permissions: [
      { key: 'reconciliation.view', label: 'Consultar inconsistencias financieras y el estado del día' },
      { key: 'reconciliation.run', label: 'Ejecutar la detección de inconsistencias' },
      { key: 'reconciliation.review', label: 'Revisar y resolver inconsistencias financieras' },
      { key: 'operational-day.close', label: 'Cerrar la fecha operativa' },
      { key: 'operational-day.reopen', label: 'Reabrir una fecha operativa cerrada' }
    ]
  },
  {
    /*
     * 160: Cuentas de Clientes, fase 1. Sin operaciones monetarias. Abrir y
     * aprobar son permisos distintos y nadie decide su propia solicitud
     * cuando el producto exige aprobación independiente.
     */
    group: 'Cuentas de clientes',
    permissions: [
      { key: 'accounts.view', label: 'Consultar cuentas y productos de cuentas' },
      { key: 'accounts.open', label: 'Solicitar aperturas de cuentas' },
      { key: 'accounts.approve', label: 'Aprobar o rechazar aperturas de cuentas' },
      { key: 'accounts.manage', label: 'Suspender, restringir y cerrar cuentas; gestionar afiliaciones' },
      { key: 'accounts.products.manage', label: 'Configurar productos de cuentas' },
      { key: 'accounts.holds.manage', label: 'Retener y liberar fondos de cuentas' },
      { key: 'accounts.deposits.approve', label: 'Decidir depósitos con doble control' },
      { key: 'accounts.deposits.execute', label: 'Ejecutar depósitos previamente aprobados' },
      { key: 'accounts.reversals.request', label: 'Solicitar reversos de depósitos y retiros' },
      { key: 'accounts.reversals.approve', label: 'Decidir reversos de cuentas' },
      { key: 'accounts.reversals.execute', label: 'Ejecutar devoluciones aprobadas en caja' },
      { key: 'accounts.deposits.create', label: 'Recibir depósitos en efectivo a cuentas en su caja' },
      { key: 'accounts.withdrawals.request', label: 'Solicitar retiros en efectivo de cuentas' },
      { key: 'accounts.withdrawals.execute', label: 'Entregar retiros en efectivo de cuentas desde su caja' },
      { key: 'accounts.withdrawals.approve', label: 'Aprobar solicitudes de retiro de cuentas' },
      { key: 'accounts.withdrawals.reject', label: 'Rechazar solicitudes de retiro de cuentas' },
      { key: 'accounts.statements.issue', label: 'Emitir estados de cuenta formales de cuentas' },
      { key: 'accounts.transfers.create', label: 'Solicitar transferencias internas entre cuentas' },
      { key: 'accounts.transfers.execute', label: 'Ejecutar transferencias internas bajo el umbral de aprobación' },
      { key: 'accounts.transfers.approve', label: 'Aprobar o rechazar transferencias internas' },
      { key: 'accounts.loan-payments.create', label: 'Pagar préstamos con fondos de cuentas autorizados por el titular' },
      { key: 'accounts.loan-payments.approve', label: 'Aprobar o rechazar pagos de préstamos desde cuentas' },
      { key: 'accounts.autodebit.manage', label: 'Registrar, suspender y revocar débitos automáticos autorizados por el titular' },
      { key: 'accounts.autodebit.approve', label: 'Aprobar, rechazar y reactivar débitos automáticos de cuotas' },
      { key: 'accounts.autodebit.configure', label: 'Configurar la ventana y los reintentos de los débitos automáticos' },
      { key: 'accounts.interest.manage', label: 'Solicitar condiciones de interés de ahorro y liquidar intereses antes de cerrar una cuenta' },
      { key: 'accounts.interest.approve', label: 'Aprobar o rechazar condiciones de interés y reversos de intereses' },
      { key: 'accounts.interest.reverse', label: 'Solicitar el reverso de intereses acreditados' },
      { key: 'accounts.fees.manage', label: 'Solicitar tarifas de comisiones de cuentas y devoluciones de comisiones' },
      { key: 'accounts.fees.approve', label: 'Aprobar o rechazar tarifas y devoluciones de comisiones de cuentas' },
      { key: 'identity.conflicts.manage', label: 'Investigar y resolver conflictos de interés y declaraciones' }
    ]
  },
  {
    group: 'Geolocalización',
    permissions: [
      { key: 'geolocation.view', label: 'Consultar ubicaciones autorizadas' },
      { key: 'geolocation.exact.view', label: 'Consultar coordenadas exactas' },
      { key: 'geolocation.capture', label: 'Capturar y corregir ubicaciones' },
      { key: 'geolocation.verify', label: 'Revisar ubicaciones presenciales' },
      { key: 'geolocation.manage', label: 'Configurar geolocalización de la empresa' }
    ]
  },
  {
    group: 'Sucursales',
    permissions: [
      { key: 'branches.view', label: 'Ver sucursales autorizadas' },
      { key: 'branches.view-all', label: 'Ver todas las sucursales' },
      { key: 'branches.manage', label: 'Crear y administrar sucursales' },
      { key: 'branches.users.assign', label: 'Asignar usuarios a sucursales' },
      { key: 'branches.clients.transfer', label: 'Transferir clientes entre sucursales' },
      { key: 'branches.loans.transfer', label: 'Transferir préstamos entre sucursales' },
      { key: 'branches.reports.view', label: 'Ver reportes consolidados por sucursal' }
    ]
  },
  {
    group: 'Seguridad',
    permissions: [
      { key: 'team.view', label: 'Ver usuarios' },
      { key: 'team.manage', label: 'Agregar y editar usuarios' },
      { key: 'team.password.reset', label: 'Restablecer contraseñas de usuarios' },
      { key: 'users.mfa.reset', label: 'Restablecer MFA de otros usuarios' },
      { key: 'roles.view', label: 'Ver roles y permisos' },
      { key: 'roles.manage', label: 'Administrar roles' },
      { key: 'audit.view', label: 'Ver el historial de auditoría' },
      /*
       * Auditoría interna y administrativa entran con `audit.view`. Accesos,
       * credenciales y sesiones piden permiso aparte: un auditor financiero
       * no necesita saber desde qué dirección entra cada persona, y dárselo
       * «porque ya audita» amplía sin querer quién lee esos registros.
       */
      { key: 'audit.security.view', label: 'Ver la auditoría de accesos y seguridad' },
      { key: 'audit.system.view', label: 'Ver la actividad técnica de la plataforma' }
    ]
  },
  {
    /*
     * Cumplimiento (197). Gobiernan el programa, no dan acceso a casos ni ROS:
     * eso lo concede solo una designación de oficial confirmada por otra
     * persona, nunca un rol ni el comodín del propietario.
     */
    group: 'Cumplimiento',
    permissions: [
      { key: 'compliance.view', label: 'Consultar el programa de cumplimiento' },
      { key: 'compliance.profile.manage', label: 'Proponer el perfil regulatorio' },
      { key: 'compliance.profile.approve', label: 'Aprobar el perfil regulatorio' },
      { key: 'compliance.officer.manage', label: 'Proponer y revocar al oficial de cumplimiento' },
      { key: 'compliance.officer.confirm', label: 'Confirmar la designación del oficial de cumplimiento' },
      { key: 'compliance.policies.manage', label: 'Preparar políticas de cumplimiento' },
      { key: 'compliance.policies.approve', label: 'Aprobar y revocar políticas de cumplimiento' },
      { key: 'compliance.program.manage', label: 'Gestionar el programa institucional de cumplimiento' },
      { key: 'compliance.program.review', label: 'Validar el programa institucional de cumplimiento' },
      { key: 'compliance.reports.view', label: 'Consultar reportes regulatorios confidenciales' },
      { key: 'compliance.reports.prepare', label: 'Preparar reportes regulatorios' },
      { key: 'compliance.reports.approve', label: 'Revisar reportes regulatorios' },
      { key: 'compliance.reports.export', label: 'Exportar y registrar constancias regulatorias' },
      { key: 'compliance.investigations.view', label: 'Consultar alertas e investigaciones confidenciales' },
      { key: 'compliance.investigations.manage', label: 'Gestionar alertas e investigaciones confidenciales' },
      { key: 'compliance.investigations.decide', label: 'Revisar decisiones de investigaciones confidenciales' },
      { key: 'compliance.screening.view', label: 'Consultar verificaciones de listas restrictivas' },
      { key: 'compliance.screening.run', label: 'Ejecutar verificaciones de listas restrictivas' },
      { key: 'compliance.screening.review', label: 'Revisar coincidencias de listas restrictivas' },
      { key: 'compliance.pep.manage', label: 'Registrar verificaciones manuales PEP' },
      { key: 'compliance.pep.approve', label: 'Revisar PEP con autorización de alta gerencia' }
    ]
  },
  {
    group: 'Configuración',
    permissions: [
      { key: 'organization.view', label: 'Ver la configuración de la empresa' },
      { key: 'organization.manage', label: 'Editar la empresa y sus políticas' },
      { key: 'organization.mfa.policy', label: 'Administrar la política MFA obligatoria' },
      { key: 'subscription.view', label: 'Ver la suscripción' },
      { key: 'subscription.manage', label: 'Contratar y administrar la suscripción' }
    ]
  },
  {
    /*
     * Tres familias separadas a propósito.
     *
     * Quien administra el expediente de personal —altas, contratos,
     * documentos— no tiene por qué ver los sueldos, y quien prepara la
     * nómina no tiene por qué poder aprobarla. Un solo permiso de
     * «empleados» obligaría a dar las tres cosas juntas.
     *
     * `employees.salary.view` es el que enmascara: sin él, el listado y la
     * ficha llegan **sin importes**, no con los importes ocultos por CSS.
     */
    group: 'Empleados y nómina',
    permissions: [
      { key: 'employees.view', label: 'Ver empleados' },
      { key: 'employees.create', label: 'Registrar empleados' },
      { key: 'employees.edit', label: 'Editar empleados' },
      { key: 'employees.terminate', label: 'Registrar bajas y reingresos' },
      { key: 'employees.documents.view', label: 'Ver documentos del empleado' },
      { key: 'employees.documents.upload', label: 'Subir documentos del empleado' },
      { key: 'employees.salary.view', label: 'Ver salarios y datos bancarios' },
      { key: 'employees.salary.manage', label: 'Cambiar salarios' },
      { key: 'employees.advances.manage', label: 'Registrar adelantos al personal' },
      { key: 'payroll.view', label: 'Ver nóminas' },
      { key: 'payroll.manage', label: 'Crear y calcular nóminas' },
      { key: 'payroll.approve', label: 'Aprobar y cerrar nóminas' },
      { key: 'payroll.cancel', label: 'Anular nóminas' },
      { key: 'payroll.concepts.manage', label: 'Configurar conceptos de nómina' }
    ]
  }
] as const;

export type PermissionKey =
  (typeof PERMISSION_CATALOG)[number]['permissions'][number]['key'];

export const PERMISSION_KEYS = PERMISSION_CATALOG
  .flatMap((group) => group.permissions.map((permission) => permission.key)) as PermissionKey[];

export const PERMISSION_DEPENDENCIES: Partial<Record<PermissionKey, PermissionKey[]>> = {
  /*
   * Ver el salario exige ver al empleado; cambiarlo exige poder verlo. Y
   * toda la nómina exige `employees.view`: una nómina sin poder mirar a
   * quién se le paga no se puede revisar.
   */
  'employees.create': ['employees.view'],
  'employees.edit': ['employees.view'],
  'employees.terminate': ['employees.view', 'employees.edit'],
  'employees.documents.view': ['employees.view'],
  'employees.documents.upload': ['employees.documents.view'],
  'employees.salary.view': ['employees.view'],
  'employees.salary.manage': ['employees.salary.view'],
  'employees.advances.manage': ['employees.view', 'employees.salary.view'],
  'payroll.view': ['employees.view'],
  'payroll.manage': ['payroll.view', 'employees.salary.view'],
  'payroll.approve': ['payroll.view'],
  'payroll.cancel': ['payroll.view'],
  'payroll.concepts.manage': ['payroll.view'],
  'agenda.create': ['agenda.view'],
  'agenda.edit': ['agenda.view'],
  'agenda.complete': ['agenda.view'],
  'agenda.assign': ['agenda.view', 'team.view'],
  'clients.scope.institution': ['branches.view-all'],
  'clients.sensitive.view': ['clients.view'],
  'clients.export': ['clients.view'],
  'clients.create': ['clients.view'],
  'clients.edit': ['clients.view'],
  'clients.income.view': ['clients.view'],
  'clients.income.edit': ['clients.income.view', 'clients.edit'],
  'clients.approve': ['clients.view'],
  'clients.reopen': ['clients.view', 'clients.edit'],
  'clients.archive': ['clients.view'],
  'clients.anonymize': ['clients.view'],
  'clients.purge': ['clients.view'],
  'clients.assign': ['clients.view', 'team.view'],
  'clients.documents.view': ['clients.view'],
  'clients.documents.upload': ['clients.documents.view'],
  'portfolio.assigned': ['clients.view', 'loans.view', 'payments.view'],
  'portfolio.officers.view': ['clients.view', 'team.view'],
  'portfolio.officers.manage': ['portfolio.officers.view'],
  'portfolio.officers.transfer': ['portfolio.officers.view', 'loans.view'],
  'loans.create': ['loans.view', 'clients.view'],
  'loan-products.manage': ['loan-products.view'],
  'loans.edit': ['loans.view'],
  'loans.approve': ['loans.view'],
  'loans.contracts.view': ['loans.view'],
  'loans.contracts.manage': ['loans.contracts.view'],
  'loans.contracts.archive': ['loans.contracts.view'],
  'loans.disburse': ['loans.view', 'loans.contracts.view'],
  /*
   * Salirse del rango es una excepción sobre el registro, no una capacidad
   * suelta: sin poder registrar préstamos no hay nada sobre lo que ejercerla.
   */
  'loans.interest-rate.override': ['loans.view', 'loans.create'],
  /*
   * Perdonar mora mueve dinero: exige poder ver la cobranza sobre la que se
   * decide, no solo tener el permiso suelto.
   */
  'collections.late-fee.waive': ['collections.view', 'loans.view'],
  /*
   * Cambiar la tasa de un préstamo desembolsado altera cuotas que el cliente
   * ya tiene comunicadas. Exige además `loans.edit`, que es el permiso que
   * hoy gobierna modificar términos: quien no puede tocar un préstamo sin
   * desembolsar no debería poder tocar uno vivo.
   */
  'loans.interest-rate.change': ['loans.view', 'loans.edit'],
  'loans.audit.view': ['loans.view'],
  'audit.security.view': ['audit.view'],
  'audit.system.view': ['audit.view'],
  'guarantees.view': ['loans.view', 'clients.view'],
  'guarantees.create': ['guarantees.view'],
  'guarantees.validate': ['guarantees.view'],
  'guarantees.archive': ['guarantees.view'],
  'collections.view': ['loans.view', 'clients.view'],
  'collections.create': ['collections.view'],
  'portfolio.segments.view': ['reports.view', 'loans.view', 'clients.view'],
  'portfolio.segments.manage': ['portfolio.segments.view'],
  'portfolio.targets.manage': ['portfolio.segments.view', 'team.view'],
  'portfolio.assign': ['portfolio.segments.view', 'team.view'],
  'portfolio.export': ['portfolio.segments.view', 'reports.export'],
  'collection-goals.view': ['reports.view'],
  'collection-goals.manage': ['collection-goals.view'],
  'workouts.view': ['loans.view'],
  'workouts.create': ['workouts.view'],
  'workouts.approve': ['workouts.view'],
  'workouts.apply': ['workouts.view', 'loans.create'],
  'financial.disbursements.reverse': ['loans.view', 'loans.disburse'],
  'payments.create': ['payments.view', 'loans.view'],
  'payments.void': ['payments.view', 'loans.view'],
  'cash.registers.manage': ['cash.view', 'branches.view'],
  'cash.cashiers.manage': ['cash.view', 'branches.view', 'team.view'],
  'cash.officers.manage': ['cash.view', 'branches.view', 'team.view'],
  'cash.dualprofile.override': ['cash.cashiers.manage', 'cash.officers.manage'],
  'cash.limits.manage': ['cash.view', 'branches.view'],
  'cash.limits.approve-exception': ['cash.view', 'branches.view'],
  'cash.transfers.request': ['cash.view', 'branches.view'],
  'cash.transfers.approve': ['cash.view', 'branches.view'],
  'cash.transfers.view-all': ['cash.view'],
  'cash.transfers.extraordinary': ['cash.transfers.request', 'cash.transfers.approve'],
  'cash.audits.request': ['cash.view', 'branches.view'],
  'cash.audits.declare': ['cash.view'],
  'cash.audits.resolve': ['cash.view', 'branches.view'],
  'cash.differences.review': ['cash.view'],
  'cash.differences.approve': ['cash.view', 'cash.differences.review'],
  'cash.differences.close': ['cash.view', 'cash.differences.review'],
  'cash.differences.tolerance.manage': ['cash.view', 'branches.view'],
  'cash.legacy.regularize': ['cash.view', 'branches.view', 'accounting.view'],
  'cash.sessions.open': ['cash.view', 'branches.view'],
  'cash.sessions.fund': ['cash.view', 'cash.sessions.open', 'branches.view'],
  'cash.sessions.operate': ['cash.view'],
  'cash.sessions.review': ['cash.view'],
  'cash.sessions.approve': ['cash.view', 'cash.sessions.review'],
  'cash.sessions.reopen': ['cash.view', 'cash.sessions.review'],
  'cash.movements.create': ['cash.view', 'cash.sessions.operate'],
  'cash.movements.reverse': ['cash.view', 'cash.sessions.review'],
  'cash.reports.view': ['cash.view', 'reports.view'],
  'cash.reconciliation.bypass': ['cash.view', 'payments.create'],
  'cash.reconciliation.approve-exception': ['cash.sessions.approve'],
  'cash.vault.manage': ['cash.view', 'branches.view'],
  'cash.custody.open': ['cash.view', 'branches.view'],
  'cash.custody.review': ['cash.view'],
  'cash.custody.approve': ['cash.view', 'cash.custody.review'],
  'cash.custody.reopen': ['cash.view', 'cash.custody.review'],
  'accounting.settings.manage': ['accounting.view'],
  'accounting.accounts.manage': ['accounting.view'],
  'accounting.mappings.manage': ['accounting.view', 'branches.view'],
  'accounting.period.manage': ['accounting.view'],
  'accounting.period.reopen': ['accounting.view', 'accounting.period.manage'],
  'accounting.year_close': ['accounting.view', 'accounting.period.manage'],
  'accounting.adoption.prepare': ['accounting.view'],
  'accounting.adoption.approve': ['accounting.view'],
  'accounting.retention.manage': ['accounting.view'],
  'accounting.journal.create': ['accounting.view'],
  'accounting.journal.post': ['accounting.view'],
  'accounting.accrual.run': ['accounting.view'],
  'accounting.provision.manage': ['accounting.view'],
  'accounting.charge_off.request': ['accounting.view', 'loans.view'],
  'accounting.charge_off.approve': ['accounting.view', 'loans.view'],
  'accounting.unmapped.resolve': ['accounting.view', 'branches.view'],
  'accounting.export': ['accounting.view'],
  'fiscal.view': ['accounting.view'],
  'fiscal.manage': ['fiscal.view', 'accounting.view'],
  'fiscal.documents.issue': ['fiscal.view', 'accounting.view'],
  'fiscal.documents.void': ['fiscal.view', 'accounting.view'],
  'fiscal.reports.export': ['fiscal.view', 'accounting.view'],
  'notifications.manage': ['notifications.view'],
  'reports.export': ['reports.view'],
  'geolocation.exact.view': ['geolocation.view'],
  'geolocation.capture': ['geolocation.view'],
  'geolocation.verify': ['geolocation.view', 'geolocation.exact.view'],
  'geolocation.manage': ['geolocation.view'],
  'branches.view-all': ['branches.view'],
  'branches.manage': ['branches.view', 'branches.view-all'],
  'branches.users.assign': ['branches.view', 'branches.view-all', 'team.view'],
  'branches.clients.transfer': ['branches.view', 'clients.view'],
  'branches.loans.transfer': ['branches.view', 'loans.view'],
  'branches.reports.view': ['branches.view', 'reports.view'],
  'team.manage': ['team.view'],
  'team.password.reset': ['team.view'],
  'users.mfa.reset': ['team.view'],
  'roles.manage': ['roles.view'],
  'organization.manage': ['organization.view'],
  'organization.mfa.policy': ['organization.view'],
  'subscription.manage': ['subscription.view'],
  'accounts.open': ['accounts.view', 'clients.view'],
  'accounts.approve': ['accounts.view'],
  'accounts.manage': ['accounts.view'],
  'accounts.fees.manage': ['accounts.view'],
  'accounts.fees.approve': ['accounts.view'],
  'accounts.products.manage': ['accounts.view'],
  'accounts.holds.manage': ['accounts.view'],
  'accounts.deposits.approve': ['accounts.view'],
  'accounts.deposits.execute': ['accounts.view','accounts.deposits.create'],
  'accounts.reversals.request': ['accounts.view'],
  'accounts.reversals.approve': ['accounts.view'],
  'accounts.reversals.execute': ['accounts.view'],
  'accounts.deposits.create': ['accounts.view'],
  'accounts.withdrawals.request': ['accounts.view'],
  'accounts.withdrawals.execute': ['accounts.view', 'accounts.withdrawals.request'],
  'accounts.withdrawals.approve': ['accounts.view'],
  'accounts.withdrawals.reject': ['accounts.view'],
  'accounts.statements.issue': ['accounts.view'],
  'accounts.transfers.create': ['accounts.view'],
  'accounts.transfers.execute': ['accounts.view', 'accounts.transfers.create'],
  'accounts.transfers.approve': ['accounts.view'],
  'accounts.loan-payments.create': ['accounts.view', 'payments.create'],
  'accounts.loan-payments.approve': ['accounts.view', 'payments.create'],
  'accounts.autodebit.manage': ['accounts.view', 'loans.view'],
  'accounts.autodebit.approve': ['accounts.view', 'loans.view'],
  'accounts.autodebit.configure': ['accounts.view'],
  'accounts.interest.manage': ['accounts.view'],
  'accounts.interest.approve': ['accounts.view'],
  'accounts.interest.reverse': ['accounts.view'],
  'identity.conflicts.manage': ['clients.view'],
  'clients.compliance.view': ['clients.view'],
  'clients.compliance.edit': ['clients.compliance.view', 'clients.view'],
  'clients.compliance.review': ['clients.compliance.view', 'clients.view'],
  'clients.company.manage': ['clients.view', 'clients.edit'],
  'clients.company.review': ['clients.view'],
  'clients.related.view': ['clients.view'],
  'compliance.profile.manage': ['compliance.view'],
  'compliance.profile.approve': ['compliance.view'],
  'compliance.officer.manage': ['compliance.view'],
  'compliance.officer.confirm': ['compliance.view'],
  'compliance.policies.manage': ['compliance.view'],
  'compliance.policies.approve': ['compliance.view'],
  'compliance.program.manage': ['compliance.view', 'branches.view-all'],
  'compliance.program.review': ['compliance.view', 'branches.view-all'],
  'compliance.reports.view': ['compliance.view', 'branches.view-all'],
  'compliance.reports.prepare': ['compliance.reports.view'],
  'compliance.reports.approve': ['compliance.reports.view'],
  'compliance.reports.export': ['compliance.reports.view'],
  'compliance.investigations.view': ['compliance.view', 'branches.view-all'],
  'compliance.investigations.manage': ['compliance.investigations.view'],
  'compliance.investigations.decide': ['compliance.investigations.view'],
  'compliance.screening.view': ['clients.compliance.view'],
  'compliance.screening.run': ['compliance.screening.view', 'clients.compliance.view'],
  'compliance.screening.review': ['compliance.screening.view', 'clients.compliance.view'],
  'compliance.pep.manage': ['compliance.screening.view', 'clients.compliance.view'],
  'compliance.pep.approve': ['compliance.screening.view', 'clients.compliance.view']
};

export const OWNER_ONLY_GRANT_PERMISSIONS: PermissionKey[] = [
  'accounting.settings.manage',
  'accounting.accounts.manage',
  'accounting.mappings.manage',
  'accounting.period.manage',
  'accounting.period.reopen',
  'accounting.year_close',
  'accounting.adoption.prepare',
  'accounting.adoption.approve',
  'accounting.retention.manage',
  'accounting.journal.create',
  'accounting.journal.post',
  'accounting.accrual.run',
  'accounting.provision.manage',
  'accounting.charge_off.request',
  'accounting.charge_off.approve',
  'cash.legacy.regularize',
  'accounting.unmapped.resolve',
  'accounting.export',
  'fiscal.manage',
  'fiscal.documents.void',
  'fiscal.reports.export',
  'clients.archive',
  'clients.anonymize',
  'clients.purge',
  'users.mfa.reset',
  'organization.mfa.policy',
  /*
   * Ver la suscripción es ver el plan, el medio de pago y las facturas de la
   * empresa: dinero, no operación. Se concede como se concede administrarla,
   * solo desde la cuenta propietaria. Un administrador que necesite conocer los
   * límites del plan los ve igual en los avisos de módulo bloqueado.
   */
  'subscription.view',
  'subscription.manage',
  'loan-products.manage',
  'guarantees.validate',
  'guarantees.archive',
  'workouts.approve',
  'workouts.apply',
  'financial.disbursements.reverse',
  'notifications.manage',
  'portfolio.segments.manage',
  'portfolio.targets.manage',
  'portfolio.assign',
  'portfolio.export',
  'portfolio.officers.manage',
  'portfolio.officers.transfer',
  'collection-goals.manage',
  'geolocation.exact.view',
  'geolocation.verify',
  'geolocation.manage',
  'branches.view-all',
  'branches.manage',
  'branches.users.assign',
  'branches.clients.transfer',
  'branches.loans.transfer',
  'branches.reports.view',
  'cash.registers.manage',
  'cash.cashiers.manage',
  'cash.officers.manage',
  'cash.dualprofile.override',
  'cash.limits.manage',
  'cash.limits.approve-exception',
  'cash.transfers.approve',
  'cash.transfers.extraordinary',
  'cash.audits.request',
  'cash.audits.resolve',
  'cash.differences.approve',
  'cash.differences.close',
  'cash.differences.tolerance.manage',
  'cash.sessions.fund',
  'cash.sessions.review',
  'cash.sessions.approve',
  'cash.sessions.reopen',
  'cash.movements.reverse',
  'cash.reconciliation.bypass',
  'cash.reconciliation.approve-exception',
  'cash.vault.manage',
  'cash.custody.review',
  'cash.custody.approve',
  'cash.custody.reopen',
  /*
   * Cuentas de Clientes (160) es un módulo regulado: ningún rol del sistema
   * recibe sus permisos ni los de cumplimiento por defecto. Los concede el
   * propietario cuando la empresa decide operarlo.
   */
  'accounts.view',
  'accounts.open',
  'accounts.approve',
  'accounts.manage',
  'accounts.products.manage',
  'accounts.holds.manage',
  'accounts.deposits.approve', 'accounts.deposits.execute', 'accounts.reversals.request', 'accounts.reversals.approve', 'accounts.reversals.execute',
  'accounts.deposits.create',
  'accounts.withdrawals.request',
  'accounts.withdrawals.execute',
  'accounts.withdrawals.approve',
  'accounts.withdrawals.reject',
  'accounts.statements.issue',
  'accounts.transfers.create',
  'accounts.transfers.execute',
  'accounts.transfers.approve',
  'accounts.loan-payments.create',
  'accounts.loan-payments.approve',
  'accounts.autodebit.manage',
  'accounts.autodebit.approve',
  'accounts.autodebit.configure',
  'accounts.interest.manage',
  'accounts.interest.approve',
  'accounts.interest.reverse',
  'accounts.fees.manage',
  'accounts.fees.approve',
  'clients.compliance.view',
  'clients.compliance.edit',
  'clients.compliance.review',
  'clients.income.view', 'clients.income.edit',
  'clients.company.review',
  'identity.conflicts.manage',
  /* Cumplimiento (197): lo concede el propietario a quien gobierne el programa. */
  'compliance.view',
  'compliance.profile.manage',
  'compliance.profile.approve',
  'compliance.officer.manage',
  'compliance.officer.confirm',
  'compliance.policies.manage',
  'compliance.policies.approve',
  'compliance.program.manage',
  'compliance.program.review',
  'compliance.reports.view',
  'compliance.reports.prepare',
  'compliance.reports.approve',
  'compliance.reports.export',
  'compliance.investigations.view',
  'compliance.investigations.manage',
  'compliance.investigations.decide',
  'compliance.screening.view',
  'compliance.screening.run',
  'compliance.screening.review',
  'compliance.pep.manage',
  'compliance.pep.approve'
];

const EXPLICIT_ADMIN_PERMISSIONS: PermissionKey[] = [
  'loan-products.manage',
  'guarantees.validate',
  'guarantees.archive',
  'workouts.approve',
  'workouts.apply',
  'financial.disbursements.reverse'
];

export const DEFAULT_TENANT_ROLES = [
  {
    code: 'OWNER',
    name: 'Propietario',
    description: 'Control total de la empresa, la suscripción y los usuarios.',
    permissions: ['*'],
    isOwner: true
  },
  {
    code: 'ADMIN',
    name: 'Administrador',
    description: 'Administra clientes, préstamos, cobros y usuarios.',
    permissions: PERMISSION_KEYS.filter(
      (permission) => ![
        'roles.manage',
        'portfolio.assigned',
        'clients.scope.own', 'clients.scope.portfolio', 'clients.scope.institution',
        'clients.scope.legacy', 'clients.lookup', 'clients.lookup.identifiers', 'clients.lookup.name',
        ...EXPLICIT_ADMIN_PERMISSIONS,
        ...OWNER_ONLY_GRANT_PERMISSIONS
      ].includes(permission)
    ),
    isOwner: false
  },
  {
    code: 'COLLECTOR',
    name: 'Cobrador',
    description: 'Consulta clientes y préstamos, y registra cobros.',
    permissions: [
      'dashboard.view', 'clients.view', 'clients.create', 'clients.scope.portfolio', 'clients.sensitive.view', 'clients.export',
      'loans.view', 'payments.view', 'payments.create',
      'collections.view', 'collections.create', 'portfolio.assigned',
      'agenda.view', 'agenda.create', 'agenda.edit', 'agenda.complete',
      'notifications.view', 'reports.view', 'collection-goals.view',
      'geolocation.view', 'geolocation.capture', 'branches.view',
      'cash.view', 'cash.sessions.open', 'cash.sessions.operate'
    ],
    isOwner: false
  },
  {
    code: 'VIEWER',
    name: 'Consulta',
    description: 'Acceso de solo lectura a la operación.',
    permissions: [
      'dashboard.view', 'clients.view', 'clients.scope.branches', 'clients.sensitive.view', 'clients.export', 'loans.view', 'payments.view',
      'agenda.view', 'notifications.view', 'reports.view', 'branches.view',
      'cash.view'
    ],
    isOwner: false
  },
  {
    code: 'CASHIER',
    name: 'Cajero',
    description: 'Opera la caja que le asigna el oficial, registra '
      + 'movimientos y declara el cierre diario. No entrega su propio '
      + 'fondo inicial.',
    permissions: [
      'dashboard.view', 'branches.view', 'cash.view',
      'cash.sessions.operate', 'cash.movements.create',
      'payments.view', 'payments.create', 'clients.view', 'clients.scope.branches', 'clients.sensitive.view', 'clients.export', 'loans.view'
    ],
    isOwner: false
  },
  {
    code: 'CASH_OFFICER',
    name: 'Oficial de caja',
    description: 'Habilita y fondea cajeros de su sucursal, supervisa '
      + 'jornadas y realiza el cuadre y cierre final.',
    permissions: [
      'dashboard.view', 'branches.view', 'team.view',
      'cash.view', 'cash.cashiers.manage', 'cash.sessions.open',
      'cash.sessions.fund', 'cash.sessions.operate', 'cash.sessions.review',
      'cash.sessions.approve', 'cash.sessions.reopen', 'cash.movements.create',
      'cash.movements.reverse', 'reports.view', 'cash.reports.view',
      'cash.reconciliation.approve-exception', 'cash.custody.open',
      'payments.view', 'clients.scope.branches'
    ],
    isOwner: false
  }
] as const;

export async function createDefaultTenantRoles(
  client: PoolClient,
  tenantId: string
): Promise<void> {
  for (const role of DEFAULT_TENANT_ROLES) {
    await client.query(
      `INSERT INTO roles
        (tenant_id, code, name, description, permissions, is_system, is_owner)
       VALUES ($1, $2, $3, $4, $5::text[], true, $6)
       ON CONFLICT (tenant_id, code) DO NOTHING`,
      [tenantId, role.code, role.name, role.description, [...role.permissions], role.isOwner]
    );
  }
}

export function legacyRoleFromCode(code: string): 'ADMIN' | 'COLLECTOR' | 'VIEWER' | 'CUSTOM' {
  if (code === 'ADMIN' || code === 'COLLECTOR' || code === 'VIEWER') return code;
  return 'CUSTOM';
}

export function grantsPermission(permissions: string[], permission: string): boolean {
  return permissions.includes(permission) || (!permission.startsWith('compliance.investigations.') && !permission.startsWith('compliance.reports.') && !permission.startsWith('compliance.program.') && !permission.startsWith('clients.lookup.') && permissions.includes('*'));
}

/** Administrative authority over a role is distinct from permission to use its functions. */
export function canAdministerRolePermissions(
  actor: { role: string; roleCode: string; permissions: string[] },
  permissions: readonly string[]
): boolean {
  return (actor.role === 'OWNER' && actor.roleCode === 'OWNER')
    || permissions.every((permission) => grantsPermission(actor.permissions, permission));
}

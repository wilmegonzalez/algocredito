import { unsavedChangesGuard } from './shared/services/unsaved-changes.service';
import { inject } from '@angular/core';
import { Router, type Routes } from '@angular/router';
import {
  authGuard,
  guestGuard,
  passwordChangeGuard,
  passwordResolvedGuard,
  anyPermissionGuard,
  cashModuleGuard,
  permissionGuard,
  saasOnlyGuard
} from './core/auth.guard';

export const routes: Routes = [
  {
    path: 'acceso',
    canActivate: [guestGuard],
    loadComponent: () => import('./features/auth/pages/auth.page').then((m) => m.AuthPage)
  },
  {
    path: 'recuperar-contrasena',
    canActivate: [guestGuard],
    loadComponent: () => import('./features/auth/pages/password-recovery.page').then((m) => m.PasswordRecoveryPage)
  },
  {
    path: 'cambiar-clave',
    canActivate: [passwordChangeGuard],
    loadComponent: () => import('./features/auth/pages/change-password.page').then((m) => m.ChangePasswordPage)
  },
  {
    path: '',
    canActivate: [authGuard, passwordResolvedGuard],
    loadComponent: () => import('./layout/app-shell.component').then((m) => m.AppShellComponent),
    children: [
      { path: 'inicio', canActivate: [permissionGuard('dashboard.view')], loadComponent: () => import('./features/dashboard/pages/dashboard.page').then((m) => m.DashboardPage) },
      { path: 'administracion/numeraciones', canDeactivate: [unsavedChangesGuard], canActivate: [saasOnlyGuard, permissionGuard('organization.manage')], loadComponent: () => import('./features/numbering/numbering.page').then(m => m.NumberingPage) },
      { path: 'configuracion-inicial', canActivate: [saasOnlyGuard,permissionGuard('organization.manage')], loadComponent: () => import('./features/onboarding/pages/onboarding.page').then(m => m.OnboardingPage) },
      { path: 'puesta-en-marcha', canActivate: [permissionGuard('organization.view')], loadComponent: () => import('./features/readiness/pages/readiness.page').then((m) => m.ReadinessPage) },
      { path: 'clientes', canDeactivate: [unsavedChangesGuard], canActivate: [permissionGuard('clients.view')], loadComponent: () => import('./features/customers/pages/clients.page').then((m) => m.ClientsPage) },
      { path: 'clientes/cumplimiento', redirectTo: ({queryParams, fragment}) => inject(Router).createUrlTree(['/cumplimiento/expedientes'], {queryParams, fragment: fragment ?? undefined}), pathMatch: 'full' },
      { path: 'clientes/cumplimiento/:clienteId', redirectTo: ({params, queryParams, fragment}) => inject(Router).createUrlTree(['/cumplimiento/expedientes', params['clienteId']], {queryParams, fragment: fragment ?? undefined}), pathMatch: 'full' },
      { path: 'cumplimiento/programa-anual', canActivate: [permissionGuard('compliance.view')], loadComponent: () => import('./features/compliance/pages/program.page').then(m => m.ProgramPage) },
      { path: 'cumplimiento/reportes-regulatorios', canActivate: [permissionGuard('compliance.reports.view')], loadComponent: () => import('./features/compliance/pages/regulatory-reports.page').then(m => m.RegulatoryReportsPage) },
      { path: 'cumplimiento/investigaciones', canActivate: [permissionGuard('compliance.investigations.view')], loadComponent: () => import('./features/compliance/pages/investigations.page').then(m => m.InvestigationsPage) },
      { path: 'cumplimiento/monitoreo', canActivate: [permissionGuard('compliance.view')], loadComponent: () => import('./features/compliance/pages/monitoring.page').then(m=>m.MonitoringPage) },
      { path: 'cumplimiento/kyb', canActivate: [permissionGuard('clients.compliance.view')], loadComponent: () => import('./features/compliance/pages/kyb.page').then(m=>m.KybPage) },
      { path: 'cumplimiento/screening', canActivate: [permissionGuard('compliance.screening.view'), permissionGuard('clients.compliance.view')], loadComponent: () => import('./features/compliance/pages/screening.page').then(m=>m.ScreeningPage) },
      { path: 'cumplimiento/expedientes', canDeactivate: [unsavedChangesGuard], canActivate: [permissionGuard('clients.compliance.view')], loadComponent: () => import('./features/accounts/pages/compliance-reviews.page').then(m=>m.ComplianceReviewsPage) },
      { path: 'cumplimiento/expedientes/:clienteId', canDeactivate: [unsavedChangesGuard], canActivate: [permissionGuard('clients.compliance.view')], loadComponent: () => import('./features/accounts/pages/compliance-review-detail.page').then(m=>m.ComplianceReviewDetailPage) },
      { path: 'clientes/grupos-economicos', canActivate: [permissionGuard('clients.view'), permissionGuard('clients.compliance.view'), permissionGuard('branches.view-all')],
        loadComponent: () => import('./features/customers/pages/economic-groups.page').then(m => m.EconomicGroupsPage) },
      { path: 'clientes/:id', canActivate: [permissionGuard('clients.view')], loadComponent: () => import('./features/customers/pages/client-detail.page').then((m) => m.ClientDetailPage) },
      { path: 'configuracion/cuentas', data: { accountsSettings: true }, runGuardsAndResolvers: 'paramsOrQueryParamsChange', canDeactivate: [unsavedChangesGuard],
        canActivate: [permissionGuard('accounts.view'), anyPermissionGuard('accounts.products.manage', 'organization.manage', 'accounts.autodebit.configure', 'audit.view')],
        loadComponent: () => import('./features/accounts/pages/accounts.page').then(m => m.AccountsPage) },
      { path: 'cuentas', canDeactivate: [unsavedChangesGuard], canActivate: [permissionGuard('accounts.view')], loadComponent: () => import('./workflows/account-opening.page').then((m) => m.AccountOpeningPage) },
      { path: 'cuentas/preparacion-empresarial', canActivate: [permissionGuard('accounts.view')], loadComponent: () => import('./features/accounts/components/business-savings.component').then(m => m.BusinessSavingsComponent) },
      { path: 'cuentas/:id', canActivate: [permissionGuard('accounts.view')], loadComponent: () => import('./features/accounts/pages/account-detail.page').then((m) => m.AccountDetailPage) },
      { path: 'valoracion-garantias', canActivate: [permissionGuard('guarantees.view'), permissionGuard('branches.view-all')],
        loadComponent: () => import('./features/loans/valuation/collateral-valuation.page').then(m => m.CollateralValuationPage) },
      { path: 'prestamos', canDeactivate: [unsavedChangesGuard], canActivate: [permissionGuard('loans.view')], loadComponent: () => import('./features/loans/pages/loans.page').then((m) => m.LoansPage) },
      { path: 'prestamos/:id/operaciones', canDeactivate: [unsavedChangesGuard], canActivate: [permissionGuard('loans.view')], loadComponent: () => import('./features/loans/pages/loan-operations.page').then((m) => m.LoanOperationsPage) },
      { path: 'prestamos/:id', canDeactivate: [unsavedChangesGuard], canActivate: [permissionGuard('loans.view')], loadComponent: () => import('./features/loans/pages/loan-detail.page').then((m) => m.LoanDetailPage) },
      { path: 'productos-prestamo', canDeactivate: [unsavedChangesGuard], canActivate: [permissionGuard('loan-products.view')], loadComponent: () => import('./features/loans/pages/loan-products.page').then((m) => m.LoanProductsPage) },
      { path: 'pagos', canActivate: [permissionGuard('payments.view')], loadComponent: () => import('./features/payments/pages/payments.page').then((m) => m.PaymentsPage) },
      { path: 'caja', canActivate: [permissionGuard('cash.view'), cashModuleGuard], loadComponent: () => import('./features/cash/pages/cash.page').then((m) => m.CashPage) },
      { path: 'contabilidad', canActivate: [permissionGuard('accounting.view')], loadComponent: () => import('./features/accounting/pages/accounting.page').then((m) => m.AccountingPage) },
      { path: 'cobranza', canActivate: [permissionGuard('collections.view')], loadComponent: () => import('./features/collections/pages/collections.page').then((m) => m.CollectionsPage) },
      { path: 'condonaciones', canActivate: [permissionGuard('collections.view')], loadComponent: () => import('./features/collections/pages/late-fee-waivers.page').then((m) => m.LateFeeWaiversPage) },
      { path: 'analisis-cartera/tasas', canActivate: [permissionGuard('reports.view')], loadComponent: () => import('./features/portfolio/pages/portfolio-rates.page').then((m) => m.PortfolioRatesPage) },
      { path: 'analisis-cartera', canActivate: [permissionGuard('reports.view')], loadComponent: () => import('./features/portfolio/pages/portfolio-aging.page').then((m) => m.PortfolioAgingPage) },
      { path: 'gestion-cartera', canActivate: [permissionGuard('portfolio.segments.view')], loadComponent: () => import('./features/portfolio/pages/portfolio-management.page').then((m) => m.PortfolioManagementPage) },
      { path: 'metas-cobro', canActivate: [permissionGuard('collection-goals.view')], loadComponent: () => import('./features/collection-goals/pages/collection-goals.page').then((m) => m.CollectionGoalsPage) },
      /*
        El catálogo primero, cada reporte en su propia dirección.

        `resumen` conserva la pantalla anterior —el resumen operativo del
        período— porque responde de un vistazo a «cómo va el mes», que ningún
        reporte del catálogo cubre entero, y porque la aplicación móvil
        instalada consume ese mismo endpoint.

        La ruta con parámetro va **después** de la literal: si no, `resumen`
        se leería como el código de un reporte y nunca llegaría a su pantalla.
      */
      {
        path: 'empleados',
        canDeactivate: [unsavedChangesGuard],
        canActivate: [permissionGuard('employees.view')],
        loadComponent: () => import('./features/employees/pages/employees.page').then((m) => m.EmployeesPage)
      },
      {
        path: 'empleados/:id',
        canActivate: [permissionGuard('employees.view')],
        loadComponent: () => import('./features/employees/pages/employee-detail.page').then((m) => m.EmployeeDetailPage)
      },
      {
        path: 'nomina',
        canActivate: [permissionGuard('payroll.view')],
        loadComponent: () => import('./features/employees/pages/payroll.page').then((m) => m.PayrollPage)
      },
      {
        path: 'nomina/conceptos',
        canActivate: [permissionGuard('payroll.view')],
        loadComponent: () => import('./features/employees/pages/payroll-concepts.page').then((m) => m.PayrollConceptsPage)
      },
      {
        path: 'nomina/:id',
        canActivate: [permissionGuard('payroll.view')],
        loadComponent: () => import('./features/employees/pages/payroll-detail.page').then((m) => m.PayrollDetailPage)
      },
      { path: 'reportes', canActivate: [permissionGuard('reports.view')], loadComponent: () => import('./features/reports/pages/reports-catalog.page').then((m) => m.ReportsCatalogPage) },
      { path: 'reportes/resumen', canActivate: [permissionGuard('reports.view')], loadComponent: () => import('./features/reports/pages/reports.page').then((m) => m.ReportsPage) },
      { path: 'reportes/programados', canActivate: [permissionGuard('reports.view'), permissionGuard('reports.export')], loadComponent: () => import('./features/reports/pages/report-schedules.page').then((m) => m.ReportSchedulesPage) },
      { path: 'reportes/:code', canActivate: [permissionGuard('reports.view')], loadComponent: () => import('./features/reports/pages/report-detail.page').then((m) => m.ReportDetailPage) },
      { path: 'notificaciones', canActivate: [permissionGuard('notifications.view')], loadComponent: () => import('./features/notifications/pages/notifications.page').then((m) => m.NotificationsPage) },
      { path: 'configuracion/comunicaciones', canActivate: [permissionGuard('notifications.view')], loadComponent: () => import('./features/communications/pages/communications.page').then((m) => m.CommunicationsPage) },
      { path: 'configuracion/notificaciones', canActivate: [permissionGuard('notifications.view')], loadComponent: () => import('./features/notifications/pages/notifications.page').then((m) => m.NotificationsPage) },
      { path: 'usuarios', canDeactivate: [unsavedChangesGuard], canActivate: [permissionGuard('team.view')], loadComponent: () => import('./features/security/pages/users.page').then((m) => m.UsersPage) },
      { path: 'horarios-acceso', canActivate: [permissionGuard('team.view')], loadComponent: () => import('./features/security/pages/access-schedules.page').then((m) => m.AccessSchedulesPage) },
      { path: 'roles', canActivate: [permissionGuard('roles.view')], loadComponent: () => import('./features/security/pages/roles.page').then((m) => m.RolesPage) },
      { path: 'auditoria', canActivate: [permissionGuard('audit.view')], loadComponent: () => import('./features/security/pages/audit.page').then((m) => m.AuditPage) },
      // Cumplimiento (197): no depende del plan comercial; el área confidencial la abre solo la designación de oficial.
      { path: 'cumplimiento', canActivate: [permissionGuard('compliance.view')], runGuardsAndResolvers: 'paramsOrQueryParamsChange', loadComponent: () => import('./features/compliance/pages/compliance.page').then((m) => m.CompliancePage) },
      { path: 'auditoria/segregacion', canActivate: [permissionGuard('audit.view')], loadComponent: () => import('./features/security/pages/sod-supervision.page').then((m) => m.SodSupervisionPage) },
      { path: 'operaciones', loadComponent: () => import('./features/operations/pages/operations.page').then((m) => m.OperationsPage) },
      // «Mis tareas» no lleva guardia de permiso: cada grupo se filtra por
      // el suyo en el backend, así que quien no pueda atender ninguno ve
      // una bandeja vacía en vez de un error de acceso.
      { path: 'mis-tareas', loadComponent: () => import('./features/operations/pages/work-inbox.page').then((m) => m.WorkInboxPage) },
      { path: 'conciliacion', canActivate: [permissionGuard('reconciliation.view')], loadComponent: () => import('./features/operations/pages/operations.page').then((m) => m.OperationsPage) },
      { path: 'perfil', loadComponent: () => import('./features/profile/pages/profile.page').then((m) => m.ProfilePage) },
      { path: 'configuracion/empresa', canDeactivate: [unsavedChangesGuard], canActivate: [permissionGuard('organization.view')], loadComponent: () => import('./features/organization/pages/company-settings.page').then((m) => m.CompanySettingsPage) },
      // Centro de documentos: contratos, recibos, garantías y expedientes,
      // todos en una lista. Cada origen lo filtra el backend por su propio
      // permiso, así que basta con tener uno para entrar.
      { path: 'documentos', canActivate: [anyPermissionGuard('loans.contracts.view', 'payments.view', 'clients.documents.view', 'guarantees.view', 'employees.documents.view', 'payroll.view')], loadComponent: () => import('./features/documents/pages/document-center.page').then((m) => m.DocumentCenterPage) },
      // Plantillas y documentos: todo lo que la empresa imprime o entrega.
      /*
       * Acerca de: información del producto, soporte y documentos legales. Sin
       * permiso: no enseña ni un dato de la empresa, y quien reporta un problema
       * necesita poder llegar a la versión desde cualquier cuenta.
       */
      { path: 'configuracion/acerca-de', loadComponent: () => import('./features/about/pages/about.page').then((m) => m.AboutPage) },
      { path: 'configuracion/plantillas', canActivate: [permissionGuard('organization.view')], loadComponent: () => import('./features/organization/pages/document-templates.page').then((m) => m.DocumentTemplatesPage) },
      { path: 'configuracion/geolocalizacion', canActivate: [permissionGuard('geolocation.view')], loadComponent: () => import('./features/geolocation/pages/geolocation.page').then((m) => m.GeolocationPage) },
      { path: 'configuracion/sucursales', canActivate: [permissionGuard('branches.view')], loadComponent: () => import('./features/organization/pages/branches.page').then((m) => m.BranchesPage) },
      { path: 'suscripcion', canActivate: [permissionGuard('subscription.view'), saasOnlyGuard], loadComponent: () => import('./features/subscription/pages/subscription.page').then((m) => m.SubscriptionPage) },
      { path: '', pathMatch: 'full', redirectTo: 'inicio' }
    ]
  },
  { path: '**', redirectTo: '' }
];

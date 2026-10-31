import type { Routes } from '@angular/router';
import { authGuard, permissionGuard } from './core/guards';
import { ShellComponent } from './shell.component';

export const routes: Routes = [
  { path: 'login', loadComponent: () => import('./features/login.component').then((m) => m.LoginComponent), title: 'Ingresar · AlgoCrédito Admin' },
  { path: 'activar', loadComponent: () => import('./features/activation.component').then((m) => m.ActivationComponent), title: 'Activar cuenta · AlgoCrédito Admin' },
  {
    path: '', component: ShellComponent, canActivate: [authGuard], children: [
      { path: 'mi-acceso', loadComponent: () => import('./features/passkeys.component').then(m => m.PasskeysComponent), title: 'Mi acceso · AlgoCrédito Admin' },
      { path: '', pathMatch: 'full', loadComponent: () => import('./features/dashboard.component').then((m) => m.DashboardComponent), title: 'Inicio · AlgoCrédito Admin' },
      { path: 'empresas', canActivate: [permissionGuard('tenants.view')], loadComponent: () => import('./features/tenants.component').then((m) => m.TenantsComponent), title: 'Empresas · AlgoCrédito Admin' },
      { path: 'empresas/:tenantId', canActivate: [permissionGuard('tenants.view')], loadComponent: () => import('./features/tenant-detail.component').then((m) => m.TenantDetailComponent), title: 'Empresa · AlgoCrédito Admin' },
      { path: 'usuarios', canActivate: [permissionGuard('users.view')], loadComponent: () => import('./features/users.component').then((m) => m.UsersComponent), title: 'Usuarios · AlgoCrédito Admin' },
      { path: 'usuarios/:userId', canActivate: [permissionGuard('users.view')], loadComponent: () => import('./features/user-detail.component').then((m) => m.UserDetailComponent), title: 'Usuario · AlgoCrédito Admin' },
      { path: 'trials', canActivate: [permissionGuard('trials.view')], loadComponent: () => import('./features/trials.component').then((m) => m.TrialsComponent), title: 'Períodos de prueba · AlgoCrédito Admin' },
      { path: 'suscripciones', canActivate: [permissionGuard('subscriptions.view')], loadComponent: () => import('./features/subscriptions.component').then((m) => m.SubscriptionsComponent), title: 'Suscripciones · AlgoCrédito Admin' },
      { path: 'solicitudes', canActivate: [permissionGuard('requests.view')], loadComponent: () => import('./features/requests.component').then((m) => m.RequestsComponent), title: 'Solicitudes · AlgoCrédito Admin' },
      { path: 'solicitudes/:requestId', canActivate: [permissionGuard('requests.view')], loadComponent: () => import('./features/request-detail.component').then((m) => m.RequestDetailComponent), title: 'Solicitud · AlgoCrédito Admin' },
      { path: 'instituciones', canActivate: [permissionGuard('institutions.view')], loadComponent: () => import('./features/institutions.component').then((m) => m.InstitutionsComponent), title: 'Instituciones · AlgoCrédito Admin' },
      { path: 'instituciones/:tenantId', canActivate: [permissionGuard('institutions.view')], loadComponent: () => import('./features/institution-detail.component').then((m) => m.InstitutionDetailComponent), title: 'Institución · AlgoCrédito Admin' },
      { path: 'ahorro', canActivate: [permissionGuard('savings.view')], loadComponent: () => import('./features/savings.component').then((m) => m.SavingsComponent), title: 'Elegibilidad de ahorro · AlgoCrédito Admin' },
      { path: 'ahorro/:tenantId', canActivate: [permissionGuard('savings.view')], loadComponent: () => import('./features/savings-detail.component').then((m) => m.SavingsDetailComponent), title: 'Ahorro · AlgoCrédito Admin' },
      { path: 'seguridad', canActivate: [permissionGuard('security.view')], loadComponent: () => import('./features/security.component').then((m) => m.SecurityComponent), title: 'Seguridad · AlgoCrédito Admin' },
      { path: 'auditoria', canActivate: [permissionGuard('audit.view')], loadComponent: () => import('./features/audit.component').then((m) => m.AuditComponent), title: 'Auditoría · AlgoCrédito Admin' },
      { path: 'estado', canActivate: [permissionGuard('platform.status.view')], loadComponent: () => import('./features/status.component').then((m) => m.StatusComponent), title: 'Estado de plataforma · AlgoCrédito Admin' },
      { path: 'configuracion', canActivate: [permissionGuard('settings.view')], loadComponent: () => import('./features/settings.component').then((m) => m.SettingsComponent), title: 'Configuración · AlgoCrédito Admin' }
    ]
  },
  { path: '**', redirectTo: '' }
];

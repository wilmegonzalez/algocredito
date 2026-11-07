import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { landingPath } from './landing-route';
import { SessionService } from './session.service';

export const authGuard = () => {
  const session = inject(SessionService);
  return session.isAuthenticated() ? true : inject(Router).createUrlTree(['/acceso']);
};

export const guestGuard = () => {
  const session = inject(SessionService);
  if (!session.isAuthenticated()) return true;
  return inject(Router).createUrlTree([
    session.session()?.requiresPasswordChange ? '/cambiar-clave' : '/inicio'
  ]);
};

export const permissionGuard = (permission: string): CanActivateFn => () => {
  const session = inject(SessionService);
  return session.hasPermission(permission)
    ? true
    : inject(Router).createUrlTree([landingPath(session)]);
};

/**
 * Deja pasar a quien tenga **alguno** de los permisos.
 *
 * El centro de documentos junta siete orígenes y cada uno tiene el suyo. El
 * backend ya filtra origen por origen, así que quien solo pueda ver recibos
 * entra y ve recibos. Exigir uno concreto dejaría fuera a gente que sí tiene
 * documentos que consultar.
 */
export const anyPermissionGuard = (
  ...permissions: string[]
): CanActivateFn => () => {
  const session = inject(SessionService);
  return permissions.some((permission) => session.hasPermission(permission))
    ? true
    : inject(Router).createUrlTree([landingPath(session)]);
};

export const saasOnlyGuard: CanActivateFn = () => {
  const session = inject(SessionService);
  return session.session()?.deployment?.subscriptionsEnabled
    ? true
    : inject(Router).createUrlTree([landingPath(session)]);
};

export const cashModuleGuard: CanActivateFn = () => {
  const session = inject(SessionService);
  return session.cashModuleEnabled()
    ? true
    : inject(Router).createUrlTree(['/pagos']);
};

export const passwordResolvedGuard: CanActivateFn = () => {
  const session = inject(SessionService);
  return session.session()?.requiresPasswordChange
    ? inject(Router).createUrlTree(['/cambiar-clave'])
    : true;
};

export const passwordChangeGuard: CanActivateFn = () => {
  const session = inject(SessionService);
  if (!session.isAuthenticated()) return inject(Router).createUrlTree(['/acceso']);
  return session.session()?.requiresPasswordChange
    ? true
    : inject(Router).createUrlTree(['/inicio']);
};

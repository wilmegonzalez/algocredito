import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { AuthService } from './auth.service';
import { SessionStore } from './session.store';

// inject() solo es válido antes del primer await: se capturan las dependencias primero.
export const authGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const auth = inject(AuthService);
  return (await auth.restore()) ? true : router.createUrlTree(['/login']);
};

export function permissionGuard(permission: string): CanActivateFn {
  return async () => {
    const router = inject(Router);
    const auth = inject(AuthService);
    const session = inject(SessionStore);
    if (!(await auth.restore())) return router.createUrlTree(['/login']);
    return session.can(permission) ? true : router.createUrlTree(['/']);
  };
}

import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { AuthStore } from './auth.store';
import { type Role, homeFor } from './auth.types';

/**
 * Port of frontend/src/components/layout/ProtectedRoute.tsx as a functional route guard.
 *
 * Not signed in -> /login, carrying the page that was asked for as `?next=` so signing in lands
 * there rather than on the dashboard (a link in an email to a pupil's own result page is the
 * case that needs it). Signed in with a role that is not allowed -> that role's home
 * (admin -> /admin, teacher -> /teacher, head_counselor -> /counselor, cashier, manager, head_manager -> /kassa, else /dashboard).
 * Returning a UrlTree instead of navigating imperatively lets the router cancel the current
 * navigation cleanly and keeps the guard pure.
 */
export function roleGuard(allowedRoles?: Role[]): CanActivateFn {
  return (_route, state) => {
    const store = inject(AuthStore);
    const router = inject(Router);
    const user = store.user();
    if (!user) return router.createUrlTree(['/login'], { queryParams: { next: state.url } });
    if (allowedRoles && !allowedRoles.includes(user.role)) return router.createUrlTree([homeFor(user.role)]);
    return true;
  };
}

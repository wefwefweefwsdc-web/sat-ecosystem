import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { AuthStore } from './auth.store';

/**
 * Preview mode ("test mode") on the client.
 *
 * The server is the authority: `is_preview` on the signed-in user is the raw column, and every
 * gated API route answers 404 to anyone outside the preview regardless of what the browser
 * believes. This guard exists so a pupil never *navigates* to a half-built page and sees it
 * fail — not to keep them out. Never gate anything here that is not also gated in the API.
 *
 * It redirects to the pupil's own home rather than showing "not allowed", for the same reason
 * the API answers 404: a refusal tells you there is something to be refused from.
 *
 * Note the guard cannot know about PREVIEW_OPEN — that is the server-side release switch, and
 * a released feature should simply have its guard removed in the same change that adds its name
 * to the variable. Until then a released feature stays reachable through its API, just not
 * through this route.
 */
export const previewGuard: CanActivateFn = () => {
  const store = inject(AuthStore);
  const router = inject(Router);
  const user = store.user();
  if (!user) return router.createUrlTree(['/login']);
  return user.is_preview === true ? true : router.createUrlTree(['/dashboard']);
};

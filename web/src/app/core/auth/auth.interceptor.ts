import {
  HttpContextToken,
  HttpErrorResponse,
  type HttpEvent,
  type HttpInterceptorFn,
  type HttpRequest,
} from '@angular/common/http';
import { inject } from '@angular/core';
import { Observable, catchError, finalize, map, shareReplay, switchMap, throwError } from 'rxjs';
import { AuthService } from './auth.service';
import { TOKEN_KEY, clearPersistedAuth } from './auth.store';

/** Set on a request to opt out of the refresh-and-retry behaviour. */
export const SKIP_AUTH_REFRESH = new HttpContextToken<boolean>(() => false);

/**
 * Set on a request to an endpoint that has no user: no bearer is attached and a 401 is
 * never retried. React expressed the same idea by not using its axios instance at all for
 * the trial flow (services/trial.ts calls `fetch` directly), and a guest must not have a
 * stale token from a previous session sent on their behalf.
 */
export const PUBLIC_REQUEST = new HttpContextToken<boolean>(() => false);

/**
 * Set on a request that must not end the session on the user's behalf.
 *
 * The refresh still runs — an expired access token with a live refresh cookie renews silently,
 * which is the whole value of it — and a session that turns out to be dead is still cleared. Only
 * the hard redirect to /login?expired=true is suppressed. The app initializer sets it because it
 * fires on every page load, including pages that made no authenticated call before it existed:
 * /, /privacy, /register, and /reset-password?token=... . Throwing somebody off a password-reset
 * link because a session they were not using has expired is the opposite of helping them.
 */
export const SILENT_AUTH_FAILURE = new HttpContextToken<boolean>(() => false);

/**
 * Port of frontend/src/lib/axios.ts.
 *
 * Request side: attach "Authorization: Bearer <token>" from localStorage.
 * Response side, on 401:
 *   - never for /auth/* calls or while on the login page (a bad password must stay a 401);
 *   - the FIRST 401 starts one refresh call; every other 401 that arrives while it is in
 *     flight waits on the same Observable (the axios "failedQueue"), then retries with the
 *     new token;
 *   - if the refresh itself fails, the session is cleared and the browser is sent to
 *     /login?expired=true (with `next`, the page it was on), except inside /exam, where a
 *     hard redirect would lose the student's answers.
 */
let refreshInFlight: Observable<string> | null = null;

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const isPublic = req.context.get(PUBLIC_REQUEST);
  return next(isPublic ? req : withBearer(req)).pipe(
    catchError((err: unknown) => {
      if (!(err instanceof HttpErrorResponse) || err.status !== 401) return throwError(() => err);
      if (isPublic || req.context.get(SKIP_AUTH_REFRESH)) return throwError(() => err);

      const pathname = window.location.pathname;
      const isInExam = pathname.includes('/exam');
      const isOnLoginPage = pathname.includes('/login');
      if (isOnLoginPage || req.url.includes('/auth/')) return throwError(() => err);

      if (!refreshInFlight) {
        refreshInFlight = auth.refresh().pipe(
          map((res) => res.access_token),
          catchError((refreshErr: unknown) => {
            // Clearing is right for every waiter and has to happen once: the session is dead.
            // Where to send the browser afterwards is not shared, so it is decided per request
            // below — this Observable is replayed to every 401 that arrived while the refresh
            // was in flight, and they do not all want the same answer.
            if (!isInExam && !isOnLoginPage) clearPersistedAuth();
            return throwError(() => refreshErr);
          }),
          finalize(() => {
            refreshInFlight = null;
          }),
          shareReplay(1),
        );
      }

      // catchError before switchMap, deliberately: it sees the refresh failing and nothing else.
      // Behind the switchMap it would also catch the retried request errors, and a 500 on the
      // retry would send a perfectly valid session to the login page.
      return refreshInFlight.pipe(
        catchError((refreshErr: unknown) => {
          const silent = req.context.get(SILENT_AUTH_FAILURE);
          if (!isInExam && !isOnLoginPage && !silent) window.location.href = loginAfterExpiry(pathname);
          return throwError(() => refreshErr);
        }),
        switchMap((token) => next(withBearer(req, token)) as Observable<HttpEvent<unknown>>),
      );
    }),
  );
};

/**
 * /login?expired=true, plus `next` = the page the session died on, so signing back in returns
 * there. The path only, never the query string: that is where a token would be, and nothing that
 * needs one is a page a dead session can be bounced from anyway.
 */
function loginAfterExpiry(pathname: string): string {
  const base = '/login?expired=true';
  return pathname === '/' ? base : base + '&next=' + encodeURIComponent(pathname);
}

function withBearer(req: HttpRequest<unknown>, token = readToken()): HttpRequest<unknown> {
  return token ? req.clone({ setHeaders: { Authorization: 'Bearer ' + token } }) : req;
}

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/** For tests: lets a spec assert that N concurrent 401s produce exactly one refresh. */
export function resetRefreshState(): void {
  refreshInFlight = null;
}

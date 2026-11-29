import {
  ApplicationConfig,
  ErrorHandler,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import {
  HttpContext,
  HttpErrorResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  NavigationEnd,
  NavigationError,
  Router,
  provideRouter,
  withComponentInputBinding,
  withInMemoryScrolling,
  withNavigationErrorHandler,
} from '@angular/router';
import { AuthService, AuthStore, SILENT_AUTH_FAILURE, authInterceptor } from '@core/auth';
import { ExamErrorHandler } from '@core/exam';
import { ChunkRecovery, isChunkLoadError } from '@core/router/chunk-recovery';
import { metaPageView } from '@core/telemetry/meta-pixel';
// By file, not via the '@ui' barrel - app.ts says why: the barrel drags every primitive, and
// the CDK overlay behind dialog/dropdown/tooltip, into the initial bundle.
import { ToastService } from './ui/toast';
import { routes } from './app.routes';

/**
 * Application-wide providers (what main.tsx + the QueryClientProvider/BrowserRouter tree did
 * in React). HttpClient gets the auth interceptor (bearer token + 401 refresh), the router
 * binds route params straight to component inputs and scrolls to the top on navigation like
 * the old ScrollToTop component.
 */
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideHttpClient(withInterceptors([authInterceptor])),
    provideRouter(
      routes,
      withComponentInputBinding(),
      // `anchorScrolling` has to be on for a `fragment` to mean anything: RouterScroller
      // calls scrollToAnchor only when it is 'enabled', and otherwise falls through to
      // scrollToPosition([0, 0]) — which is why every `fragment="books"` link used to land
      // at the top of the landing page instead of on the shelf.
      withInMemoryScrolling({ scrollPositionRestoration: 'top', anchorScrolling: 'enabled' }),
      /**
       * Every route here is a lazy `import()`, and every deploy renames every chunk, so a tab
       * left open across a deploy fails its next navigation into a route it has not already
       * loaded. The router rolls the URL back and rejects the promise - which `void
       * this.router.navigate(...)` discards at twenty-odd call sites, so the pupil presses
       * Start and simply stays where they were. Handled once, here, rather than at each of them.
       *
       * The callback runs inside the router's injection context, so `inject()` works. Returning
       * undefined leaves the router to rethrow exactly as it does today; no RedirectCommand,
       * because a redirect would both risk a loop and make the original navigate() promise
       * resolve with the redirect's result, which the callers would read as success.
       */
      withNavigationErrorHandler((event: NavigationError) => {
        if (!isChunkLoadError(event.error)) return;
        if (inject(ChunkRecovery).recover(event.url)) return;
        // Recovery already happened for this URL in this tab and did not take. Say so and stop
        // - a second reload would be a loop. `app-toaster` lives outside the router outlet, and
        // nothing on this path has an overlay open, so this is actually visible.
        inject(ToastService).toast({
          variant: 'destructive',
          title: 'The app was updated',
          description: 'Reload this page to continue.',
          duration: 0,
        });
      }),
    ),
    // Stands in for ExamErrorBoundary: logs like the default handler, and additionally
    // records the crash for the exam page to render. See core/exam/exam-error.ts.
    { provide: ErrorHandler, useClass: ExamErrorHandler },
    provideAppInitializer(refreshSignedInUser),
    provideAppInitializer(countPageViews),
  ],
};

/**
 * The Meta Pixel's page views, one per finished navigation — the first one included, since this
 * subscribes before the initial navigation ends. Which pages Meta may see is decided in
 * core/telemetry/meta-pixel.ts, not here.
 */
function countPageViews(): void {
  inject(Router).events.subscribe((event) => {
    if (event instanceof NavigationEnd) metaPageView();
  });
}

/**
 * Re-read the signed-in user once per page load.
 *
 * Until this existed, `getMe` had exactly one caller — the login page — so the user object in
 * localStorage was frozen at sign-in: an account promoted to admin, disabled, or (the reason
 * this was written) switched into preview mode carried the old values until they logged out and
 * back in. The server always knew — auth middleware re-reads the row on every request — so this
 * only stops the browser from disagreeing with it.
 *
 * Strictly best-effort. It is not awaited, so it cannot delay the first paint, and it is skipped
 * when nobody is signed in, so the landing page still costs a guest nothing.
 *
 * SILENT_AUTH_FAILURE is what makes it safe to run everywhere. This is the first authenticated
 * request the public pages have ever made, and a browser holding a session older than the
 * 14-day refresh window would otherwise be bounced to /login?expired=true on arrival —
 * including from a /reset-password?token=... link, which is exactly the person least able to
 * afford it. With the flag the refresh is still attempted, a genuinely dead session is still
 * cleared, and the visitor stays on the page they opened.
 */
function refreshSignedInUser(): void {
  const store = inject(AuthStore);
  if (!store.user()) return;
  inject(AuthService)
    .getMe(new HttpContext().set(SILENT_AUTH_FAILURE, true))
    .subscribe({
      next: (user) => store.setUser(user),
      error: (err: unknown) => {
        // Only a 401 that outlived the refresh means the session is really gone; a 500 or a dead
        // network must leave it alone. The interceptor has already emptied localStorage by now,
        // so this is the in-memory half — without it the header would go on showing a signed-in
        // user until the next navigation. Never during an exam: a page load there is recoverable
        // and signing the pupil out of the UI mid-paper is not.
        const dead = err instanceof HttpErrorResponse && err.status === 401;
        if (dead && !window.location.pathname.includes('/exam')) store.logout();
      },
    });
}

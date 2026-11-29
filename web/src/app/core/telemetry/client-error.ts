/**
 * Sends a crash in this page to `POST /api/v1/telemetry/client-error`, which turns it into the
 * same Telegram alert a server-side 500 produces.
 *
 * Nothing in here is an Angular service and nothing is injected. The one caller is the global
 * `ErrorHandler` (core/exam/exam-error.ts), which Angular constructs before the injector is
 * finished and calls at the exact moment the application is least healthy; a reporter that
 * needed DI to work would be unavailable for a whole class of the errors it exists to catch.
 * Plain module functions reading `localStorage` have no such window.
 *
 * `provideBrowserGlobalErrorListeners()` in app.config.ts already routes `window.onerror` and
 * `unhandledrejection` into that same ErrorHandler, so hooking it is enough — there is no
 * second listener to register here.
 */

/** The page's own budget, on top of the server's. A crash inside a render loop fires forever. */
const MAX_PER_PAGE = 5;

/** Auth's persisted shape — read, never written. See core/auth/auth.store.ts. */
const AUTH_KEY = 'auth-storage';

const sentKeys = new Set<string>();
let sentCount = 0;

interface ClientErrorBody {
  message: string;
  name?: string;
  stack?: string;
  url?: string;
  userId?: number;
  role?: string;
}

/**
 * Whoever this browser last logged in as, if anything. Read from storage rather than from
 * AuthStore for the reason in the file header, and sent as a claim the API labels as one —
 * the request carries no token, so the server has no way to verify it and does not pretend to.
 */
function claimant(): { userId?: number; role?: string } {
  try {
    const raw = localStorage.getItem(AUTH_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { state?: { user?: { id?: unknown; role?: unknown } } };
    const user = parsed.state?.user;
    if (!user || typeof user.id !== 'number') return {};
    return { userId: user.id, role: typeof user.role === 'string' ? user.role : undefined };
  } catch {
    return {};
  }
}

/**
 * What makes two crashes the same one for this page's purposes: the message and the first line
 * of the stack. Deliberately cruder than the server's fingerprint — this only has to stop a
 * component that throws on every change detection from sending a hundred beacons before the
 * server's own cooldown gets a chance to act.
 */
function keyOf(body: ClientErrorBody): string {
  return `${body.name ?? ''}|${body.message}|${body.stack?.split('\n')[1] ?? ''}`;
}

/**
 * A Blob, not a bare string: `sendBeacon(url, string)` sends `text/plain;charset=UTF-8`, and
 * while the route parses the body by hand and would accept that too, a beacon that announces
 * what it actually is costs nothing. `keepalive` on the fetch fallback is the same idea — the
 * request has to outlive the page that started it.
 */
function deliver(url: string, json: string): void {
  const blob = new Blob([json], { type: 'application/json' });
  try {
    if (navigator.sendBeacon?.(url, blob)) return;
  } catch {
    // Some browsers throw on a beacon over the size limit instead of returning false.
  }
  try {
    void fetch(url, { method: 'POST', body: blob, keepalive: true, credentials: 'omit' });
  } catch {
    // Offline, or a CSP that blocks it. There is nowhere left to report the failure to report.
  }
}

/** Everything this module does, wrapped so it can never be the thing that breaks the page. */
export function reportClientError(error: unknown, apiBaseUrl = '/api/v1'): void {
  try {
    if (sentCount >= MAX_PER_PAGE) return;

    const err = error instanceof Error ? error : null;
    const message = (err ? err.message : String(error)).trim();
    // "Script error." is all a browser says about a crash in another origin's script — the Meta
    // Pixel's (./meta-pixel.ts) or an extension's. Nothing in it to act on, so no alert.
    if (!message || message === 'Script error.') return;

    const body: ClientErrorBody = {
      message: message.slice(0, 300),
      name: err?.name,
      // The first line of a browser stack repeats the message; the frames start after it.
      stack: err?.stack?.split('\n').slice(1, 6).join('\n').slice(0, 1500),
      // Origin and path only, never the whole href: the query can hold a password-reset token
      // (/reset-password?token=) and the fragment an investor's share token (/investor#t=).
      // The server keeps nothing past the path, but neither may leave this tab to begin with.
      url: location.origin + location.pathname,
      ...claimant(),
    };

    const key = keyOf(body);
    if (sentKeys.has(key)) return;
    sentKeys.add(key);
    sentCount += 1;

    deliver(`${apiBaseUrl.replace(/\/$/, '')}/telemetry/client-error`, JSON.stringify(body));
  } catch {
    // As above. An error inside the error reporter is the one error nobody can be told about.
  }
}

/** For tests and for the dev console; the page budget is per load, not per navigation. */
export function resetClientErrorBudget(): void {
  sentKeys.clear();
  sentCount = 0;
}

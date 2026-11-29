/**
 * The Meta Pixel (Facebook / Instagram ads): it tells the marketing team's ad account which ad a
 * visitor came from and whether they went on to sign up. Switched off by `META_PIXEL_ID = null`.
 *
 * The pixel reports `location.href` — path, query and fragment — with every event and has no way
 * to send less, so what it is allowed to see is kept narrow here instead:
 * - only on the production host, so `ng serve` and a local build never count;
 * - only on the public pages an ad sends people to (PIXEL_PATHS): never inside the app or the
 *   exam, and never on /reset-password?token=, /investor#t= or /claim/:code;
 * - never when the query carries a credential (`/register?claim=`);
 * - none of Meta's automatic extras: `disablePushState` stops it counting route changes on its
 *   own (they are counted from the router, under these same rules) and `autoConfig` off stops it
 *   reading the page's buttons and metadata.
 *
 * Like client-error.ts, plain functions and no DI, and nothing in here may break the page.
 */

export const META_PIXEL_ID: string | null = '1746183606463859';

const PIXEL_HOSTS = new Set(['satecosystem.uz', 'www.satecosystem.uz']);

/** Where an ad lands and what a new visitor sees on the way to an account. */
const PIXEL_PATHS = new Set(['/', '/kurs', '/login', '/register', '/privacy', '/return-policy', '/trial/catalog']);

/** A query key that may carry a credential; the page is then not reported at all. */
const SECRET_PARAM = /claim|token|code|secret|key|pass/i;

const SCRIPT_URL = 'https://connect.facebook.net/en_US/fbevents.js';

interface Fbq {
  (...args: unknown[]): void;
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[];
  push: Fbq;
  loaded: boolean;
  version: string;
  disablePushState?: boolean;
}

let fbq: Fbq | null = null;

function shareable(): boolean {
  if (!META_PIXEL_ID || !PIXEL_HOSTS.has(location.hostname) || !PIXEL_PATHS.has(location.pathname)) {
    return false;
  }
  for (const key of new URLSearchParams(location.search).keys()) {
    if (SECRET_PARAM.test(key)) return false;
  }
  return true;
}

/**
 * Meta's loader snippet, unminified, run the first time a page may be reported: calls made before
 * fbevents.js arrives wait in `queue`, and the script replays them when it loads.
 */
function pixel(id: string): Fbq {
  if (fbq) return fbq;
  const stub = function (): void {
    // The snippet queues the arguments object itself, so this does too.
    if (stub.callMethod) stub.callMethod.apply(stub, arguments as unknown as unknown[]);
    else stub.queue.push(arguments);
  } as unknown as Fbq;
  stub.push = stub;
  stub.loaded = true;
  stub.version = '2.0';
  stub.queue = [];
  stub.disablePushState = true;

  const w = window as unknown as { fbq?: Fbq; _fbq?: Fbq };
  w.fbq = stub;
  w._fbq ??= stub;
  stub('set', 'autoConfig', false, id);
  stub('init', id);

  const script = document.createElement('script');
  script.async = true;
  script.src = SCRIPT_URL;
  document.head.appendChild(script);
  return (fbq = stub);
}

function track(event: string): void {
  try {
    if (!META_PIXEL_ID || !shareable()) return;
    pixel(META_PIXEL_ID)('track', event);
  } catch {
    // Marketing never gets to break the page.
  }
}

/** The page the router just finished on, if Meta may see it. Called on every NavigationEnd. */
export function metaPageView(): void {
  track('PageView');
}

/** A Meta standard event on the current page, under the same rules as a page view. */
export function metaEvent(name: 'CompleteRegistration' | 'Lead'): void {
  track(name);
}

import { Injectable, signal } from '@angular/core';

/**
 * Recovering a tab that outlived the deploy it was loaded from.
 *
 * `angular.json` sets `outputHashing: "all"`, so every deploy renames every chunk. A tab left
 * open across a deploy holds the old `index.html`, which names files the new build deleted —
 * and every route in `app.routes.ts` is a lazy `import()`. So the first navigation that tab
 * makes into a route it has not already loaded asks for a file that is gone, the import
 * rejects, the router rolls the URL back and rejects the navigation promise.
 *
 * `void this.router.navigate(...)` is a repo-wide idiom, so that rejection is discarded
 * everywhere. It surfaces as nothing at all: the pupil presses Start and stays on the
 * dashboard. That is what this module exists to fix, once, in the router rather than at each
 * of the twenty-odd call sites.
 *
 * Deliberately dependency-free — it is imported from `app.config.ts` and therefore lands in the
 * initial bundle, which is the one bundle guaranteed to have loaded before any of this matters.
 */

/** Every wording the four engines use for "I could not load that module". */
const CHUNK_MESSAGES = [
  'failed to fetch dynamically imported module', // Chromium
  'error loading dynamically imported module', // Firefox
  'importing a module script failed', // Safari
  'loading chunk',
  'unable to preload',
];

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const name = (error as { name?: unknown }).name;
  if (name === 'ChunkLoadError') return true;
  const message = (error as { message?: unknown }).message;
  if (typeof message !== 'string') return false;
  const lower = message.toLowerCase();
  return CHUNK_MESSAGES.some((m) => lower.includes(m));
}

const MARKER_KEY = 'chunk-recovery';
const MARKER_TTL_MS = 60_000;

/**
 * Pure so the loop guard can be reasoned about, and tested, without a browser.
 *
 * `false` — do not recover — only when this exact URL was already recovered within the last
 * minute. Everything else is a yes: no marker, a marker for a different URL, a stale marker, or
 * a marker that will not parse. Erring towards recovering is safe because every *other* stop
 * below is an outright refusal, so a bad marker can cost one extra page load and no more.
 */
export function shouldRecover(marker: string | null, targetUrl: string, now: number): boolean {
  if (!marker) return true;
  try {
    const parsed = JSON.parse(marker) as { url?: unknown; at?: unknown };
    if (parsed.url !== targetUrl) return true;
    if (typeof parsed.at !== 'number') return true;
    return now - parsed.at >= MARKER_TTL_MS;
  } catch {
    return true;
  }
}

@Injectable({ providedIn: 'root' })
export class ChunkRecovery {
  private readonly _recovering = signal(false);
  /**
   * True once a full page load has been asked for. Callers read it to leave their spinner up:
   * the document is being replaced, so showing an error for half a second would only flicker.
   */
  readonly recovering = this._recovering.asReadonly();

  /**
   * Ask the browser for a fresh document at `targetUrl`. Returns whether it did.
   *
   * `location.assign`, never `location.reload()`. The router restores the previous URL *before*
   * it rejects, so by the time we are called the address bar says `/dashboard` again and a
   * reload would simply re-render the dashboard — the pupil's click would be lost a second
   * time. A document load of `/exam/123` is answered with `index.html` at `no-cache`, so the
   * browser revalidates, gets the index naming the current chunks, and boots into the exam.
   *
   * Three independent stops make a loop impossible: the per-tab sessionStorage marker checked
   * here, the in-memory flag capping this at one per page load, and — if sessionStorage throws
   * at all — an outright refusal. Broken storage means *never* recover, not recover forever.
   */
  recover(targetUrl: string): boolean {
    if (this._recovering()) return false;
    try {
      const marker = sessionStorage.getItem(MARKER_KEY);
      if (!shouldRecover(marker, targetUrl, Date.now())) return false;
      sessionStorage.setItem(MARKER_KEY, JSON.stringify({ url: targetUrl, at: Date.now() }));
    } catch {
      return false;
    }
    this._recovering.set(true);
    window.location.assign(targetUrl);
    return true;
  }

  /**
   * The same hard navigation, but asked for by a person pressing a button, so it skips the
   * marker: someone who has read "the app was updated" and chosen to continue is owed the
   * attempt however many times they ask for it.
   */
  openDirectly(url: string): void {
    this._recovering.set(true);
    window.location.assign(url);
  }
}

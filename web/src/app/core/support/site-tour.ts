import { signal } from '@angular/core';

/** The tour's name in `popupOnScreen`. */
export const TOUR_POPUP = 'site-tour';

/** How long after sign-up the tour still opens by itself. Older accounts open it from the menu. */
const NEW_ACCOUNT_MS = 14 * 86_400_000;

/**
 * True while the tour is open or about to open on this visit. The dashboard's own popups
 * (what's new, connect Telegram) give way to it for the rest of the visit.
 */
export const tourPending = signal(false);

function seenKey(userId: number): string {
  return `site_tour_${userId}`;
}

export function tourSeen(userId: number): boolean {
  try {
    return localStorage.getItem(seenKey(userId)) !== null;
  } catch {
    // A private window: treat it as seen, so the tour never opens on every visit.
    return true;
  }
}

export function markTourSeen(userId: number): void {
  try {
    localStorage.setItem(seenKey(userId), String(Date.now()));
  } catch {
    // A private window: nothing to remember it in.
  }
}

/**
 * Whether this account should get the tour on its own: made in the last two weeks and has not
 * seen it on this device. Existing pupils are never interrupted by it.
 */
export function tourDue(user: { id: number; created_at?: string | null } | null, now = Date.now()): boolean {
  if (!user?.created_at) return false;
  const made = Date.parse(user.created_at);
  if (!Number.isFinite(made) || now - made > NEW_ACCOUNT_MS) return false;
  return !tourSeen(user.id);
}

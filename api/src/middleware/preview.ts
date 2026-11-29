import { createMiddleware } from "hono/factory";
import type { MiddlewareHandler } from "hono";
import { settings } from "../config";
import { notFound } from "../lib/errors";
import type { AuthEnv } from "./auth";

/**
 * Preview mode, a.k.a. test mode.
 *
 * One question, asked in one place: may *this* request see a feature that is deployed but not
 * released? Three ways the answer is yes, checked in this order:
 *
 *   1. PREVIEW_OPEN names the feature   -> yes, for everyone. This is how a feature is released.
 *   2. users.is_preview is true         -> yes. The normal case; set from the admin screen.
 *   3. PREVIEW_EMAILS names the address -> yes. Bootstrap only, so the team can test on the very
 *                                          first deploy before any flag has been set anywhere.
 *
 * Anyone else gets no. Note what "no" has to mean: **the feature does not exist**, not "you are
 * not allowed". A 403 tells a pupil there is something there, which is exactly the leak this is
 * meant to prevent, so `previewRoute` answers 404 and the SPA simply does not render the entry
 * point. A gate that advertises what it is hiding is not a gate.
 *
 * This reads `c.get("user")`, which `currentUser`/`activeUser` has already attached, so there is
 * no extra query: auth.ts fetched the whole row, is_preview included, on this same request.
 * That is also why a flag flip takes effect on the very next request with no new token.
 */

/**
 * Every feature that can be hidden behind preview mode, and what it is in words.
 *
 * The descriptions are not decoration: Admin — Testers reads this record, so whoever is
 * deciding who to add can see what they would be handing out. Adding a feature means adding an
 * entry here — the type below is derived from the keys, so a gate on a name that has not been
 * described does not compile.
 */
export const PREVIEW_FEATURES = {
  "trial-promo": {
    label: "Free week promo code",
    description:
      "After a mock sitting the pupil is given a personal code worth a free week, and can " +
      "redeem it from their results page; once the week is over they are offered a discount " +
      "on a paid plan. Testers always get both. Everyone else gets each one only while its " +
      "switch is On under Promo Codes → Automatic Rules.",
  },
} as const;

/** Feature names. Adding a feature is adding an entry to PREVIEW_FEATURES and gating on it. */
export type PreviewFeature = keyof typeof PREVIEW_FEATURES;

/**
 * Is this account a tester — somebody who sees unreleased features because of *who they are*?
 *
 * Ways 2 and 3 in the header at the top of this file, and deliberately not way 1. PREVIEW_OPEN
 * is left out on purpose: a feature released to everybody is not one anybody is testing, so an
 * account that can only see it because the gate came down is not a tester. Keeping the two
 * questions apart is what lets the pupil-facing badge say "you are testing this" and be true.
 */
export function isTester(c: { get: (k: "user") => unknown }): boolean {
  // `c.get("user")` is typed on AuthEnv, but this predicate is also called from handlers whose
  // Env is not AuthEnv (a public route that shows one extra card to a signed-in tester), so the
  // shape is narrowed here rather than demanded in the signature.
  const user = c.get("user") as { email?: string; is_preview?: boolean } | undefined;
  if (!user) return false;
  if (user.is_preview) return true;
  return !!user.email && settings.preview_emails.includes(user.email.toLowerCase());
}

/**
 * Is this request allowed to see `feature`? Safe to call in any handler that ran an auth
 * middleware; an anonymous request (no user attached) is only ever yes via PREVIEW_OPEN.
 */
export function previewing(c: { get: (k: "user") => unknown }, feature: PreviewFeature): boolean {
  if (settings.preview_open.includes(feature)) return true;
  return isTester(c);
}

/**
 * Route-level gate. Mount it after an auth middleware:
 *
 *   .get("/thing", activeUser, previewRoute("trial-promo"), handler)
 *
 * A request that is not in the preview gets the same 404 body as a route that was never
 * deployed, which is the truth as far as that account is concerned.
 */
export function previewRoute(feature: PreviewFeature): MiddlewareHandler<AuthEnv> {
  return createMiddleware<AuthEnv>(async (c, next) => {
    if (!previewing(c, feature)) throw notFound("Not Found");
    await next();
  });
}

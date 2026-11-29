import type { SubscriptionInfo, SubscriptionPlan } from './auth.types';

/**
 * Reading a subscription the way the student should see it.
 *
 * `GET /users/me` has always sent this (api/src/modules/users/serialize.ts toSubscriptionInfo),
 * and AuthStore has always persisted it, but nothing on the type declared it so no component
 * could read it. Everything here is derived from that one payload — there is no extra request.
 */

/** What the pricing page and the upgrade modal call each plan. The enum name is never shown. */
const PLAN_LABELS: Record<SubscriptionPlan, string> = {
  free: 'Free',
  basic: 'Standard',
  premium: 'Pro',
};

export function planLabel(plan: SubscriptionPlan): string {
  return PLAN_LABELS[plan];
}

/**
 * Whole days until `expires_at`, or null when the subscription never expires.
 *
 * Three things this has to get right, each of which a naive version gets wrong:
 *
 *  - **null is "never", not "expired".** A row with no expiry is an open-ended grant, and the
 *    server reads it that way too (api/src/modules/content/routes.ts:153).
 *  - **Round up, not down.** An admin granting seven days types a bare date, which the API
 *    parses as midnight at the *start* of that day (packages/contracts/src/users.ts:121). Seven
 *    days from now is therefore a little under seven times 24 hours, and flooring it would
 *    greet someone who just paid for a week with "6 days left".
 *  - **Past expiry is 0, never negative**, so a caller can treat 0 as "over" without also
 *    having to test the sign.
 */
export function daysLeft(expiresAt: string | null | undefined, now: Date = new Date()): number | null {
  if (!expiresAt) return null;
  const end = new Date(expiresAt).getTime();
  if (Number.isNaN(end)) return null;
  const ms = end - now.getTime();
  if (ms <= 0) return 0;
  return Math.ceil(ms / 86_400_000);
}

/**
 * The one line a plan badge shows. Lives here rather than on a component because two surfaces
 * render it now — the dashboard greeting and the avatar menu — and a plan's wording drifting
 * between two places in the same app is exactly the kind of thing nobody notices for months.
 *
 * Only the colours stay per-surface: the dashboard sits on the dark navy hero and the dropdown
 * on a white card, so they need opposite treatments of the same three states.
 */
export function planBadgeText(p: PlanStanding): string {
  if (p.expired) return p.label + ' · expired';
  if (p.daysLeft === null) return p.label;
  return p.label + ' · ' + p.daysLeft + (p.daysLeft === 1 ? ' day left' : ' days left');
}

/** What a badge needs to render, or null when there is nothing worth saying. */
export interface PlanStanding {
  label: string;
  /** null means open-ended — show the plan name on its own. */
  daysLeft: number | null;
  expired: boolean;
  /** A week or less to run: worth colouring differently. */
  endingSoon: boolean;
}

/**
 * The student's plan as a badge, or null for a free account — someone who has not paid is not
 * told "Free · 0 days left", they are simply told nothing.
 *
 * Deliberately keyed off `expires_at` and never off `status`. Nothing in the API ever moves a
 * row from ACTIVE to EXPIRED — the gates all compare the date at read time instead — so a
 * lapsed subscription still carries `status: "ACTIVE"` forever. A badge that trusted it would
 * show "Pro" to someone every gate is refusing, which is a worse version of the confusion this
 * badge exists to clear up.
 */
export function planStanding(
  sub: SubscriptionInfo | null | undefined,
  now: Date = new Date(),
): PlanStanding | null {
  if (!sub || sub.plan === 'free') return null;
  const left = daysLeft(sub.expires_at, now);
  return {
    label: planLabel(sub.plan),
    daysLeft: left,
    expired: left === 0,
    endingSoon: left !== null && left > 0 && left <= 7,
  };
}

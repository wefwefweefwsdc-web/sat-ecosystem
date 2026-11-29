import type { User } from '@core/auth/auth.types';
/** Advertising availability mirrors the public setting; the server alone grants access. */
export function entryTrialEligible(
  hours: number | null,
  user: User | null,
  now = Date.now(),
): boolean {
  if (!hours || hours <= 0) return false;
  if (!user) return true;
  if (!user.is_active || user.role !== 'student' || user.entry_trial_at) return false;
  const sub = user.subscription;
  if (!sub) return !user.subscription_plan || user.subscription_plan === 'free';
  if (sub.plan === 'free' || sub.status !== 'active') return true;
  const end = sub.expires_at ? Date.parse(sub.expires_at) : Infinity;
  return Number.isFinite(end) && end <= now;
}

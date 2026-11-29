import { Platform } from 'react-native';
import { useAuthStore } from '../store/auth';

/**
 * Whether the app may show plans and invite an upgrade. Both stores' builds now sell Standard
 * through the store's own billing (lib/purchases.ts), which is what App Store guideline 3.1.1
 * asks for. What stays off-limits in the app: website prices, and any hint that a pupil can
 * pay on the website instead. Prices shown here come from the store, never from this file.
 */
export const PLANS_VISIBLE = Platform.OS === 'ios' || Platform.OS === 'android';

export type PlanTier = 'free' | 'student' | 'teacher';

/** Maps backend plan values to our 3-tier system */
function mapPlan(role: string, rawPlan?: string | null): PlanTier {
  if (role === 'admin') return 'teacher'; // admins have full access
  if (role === 'teacher') return 'teacher';
  if (!rawPlan || rawPlan === 'free') return 'free';
  if (rawPlan === 'premium') return 'teacher';
  if (rawPlan === 'basic') return 'student';
  return 'free';
}

export function usePlan(): PlanTier {
  const user = useAuthStore(s => s.user);
  if (!user) return 'free';
  return mapPlan(user.role, user.subscription_plan);
}

export const PLAN_META = {
  free: { label: 'Free', color: '#64748B' },
  student: { label: 'Standard', color: '#2563EB' },
  teacher: { label: 'Pro', color: '#7C3AED' },
} as const;

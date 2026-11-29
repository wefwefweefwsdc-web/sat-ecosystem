import { TIER_LABELS } from '@core/payments';

/**
 * `?next=` is typed into the address bar as easily as it is set by the guard, so only a path on
 * this site is followed: it must start with one slash, and not two (`//evil.example` is another
 * host to a browser) or a backslash (which some browsers read as a slash). Anything else, and
 * the login page itself, falls back to the role's home.
 */
export function safeNext(raw: string | null): string | null {
  if (!raw || !raw.startsWith('/')) return null;
  if (raw.startsWith('//') || raw.startsWith('/\\')) return null;
  if (raw === '/login' || raw.startsWith('/login?') || raw.startsWith('/login/')) return null;
  return raw;
}

/**
 * The plan a landing-page pricing button sent this visitor to buy (`next=/?buy=basic`), so the
 * sign-in and sign-up pages can say why they are in the way. Null for any other `next`.
 */
export function buyingPlan(next: string | null): string | null {
  const tier = next ? /^\/\?buy=(basic|premium)$/.exec(next)?.[1] : undefined;
  return tier === 'basic' || tier === 'premium' ? TIER_LABELS[tier] : null;
}

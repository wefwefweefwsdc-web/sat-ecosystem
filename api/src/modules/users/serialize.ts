import type { SubscriptionInfo, UserResponse, UserWithSubscription } from "@sat/contracts";
import type { schema } from "../../db/client";
import { dbPlanToApi, dbRoleToApi, dbSubStatusToApi } from "../../lib/enums";
import { iso } from "../../lib/serialize";

export type DbUser = typeof schema.users.$inferSelect;
export type DbSubscription = typeof schema.subscriptions.$inferSelect;

/** schemas/user.py UserResponse (from_attributes=True, use_enum_values=True) */
export function toUserResponse(u: DbUser): UserResponse {
  return {
    id: u.id,
    email: u.email,
    full_name: u.full_name,
    phone: u.phone,
    parent_phone: u.parent_phone,
    avatar_url: u.avatar_url,
    role: dbRoleToApi[u.role],
    is_active: u.is_active,
    is_verified: u.is_verified,
    // The raw column, never a computed answer. PREVIEW_EMAILS and PREVIEW_OPEN are server-side
    // reasoning about one named feature; this field says only "this account is a tester", which
    // is what the admin list needs to show and what the SPA needs to decide what to render.
    is_preview: u.is_preview,
    personal_code: u.personal_code,
    // The raw column again. Null means the free week has never been taken; a stamp means it
    // has, and the cap in /promo-codes/activate-trial will refuse a second one for ever.
    trial_redeemed_at: iso(u.trial_redeemed_at),
    last_login_at: iso(u.last_login_at),
    created_at: iso(u.created_at)!,
    updated_at: iso(u.updated_at)!,
    region: u.region,
    district: u.district,
    school_or_center: u.school_or_center,
    entry_trial_at: iso(u.entry_trial_at),
  };
}

export function toSubscriptionInfo(s: DbSubscription | null | undefined): SubscriptionInfo | null {
  if (!s) return null;
  return {
    id: s.id,
    plan: dbPlanToApi[s.plan],
    status: dbSubStatusToApi[s.status],
    starts_at: iso(s.starts_at),
    expires_at: iso(s.expires_at),
  };
}

export function toUserWithSubscription(u: DbUser, s: DbSubscription | null | undefined): UserWithSubscription {
  return { ...toUserResponse(u), subscription: toSubscriptionInfo(s) };
}

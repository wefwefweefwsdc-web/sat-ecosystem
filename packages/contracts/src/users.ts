import { z } from "zod";
import { queryBool } from "./query";
import {
  Email,
  PyBool,
  UserRole,
  SubscriptionPlan,
  SubscriptionStatus,
} from "./common";
import { passwordSchema } from "./auth";
import { pyDatetime } from "./datetime";

export const UserResponse = z.object({
  id: z.number().int(),
  email: z.string(),
  full_name: z.string().nullable(),
  phone: z.string().nullable(),
  /**
   * The guardian's number. Null for every account that predates the column and for every
   * registration from the shipped mobile app; the results page asks for it at the moment the
   * pupil wants to share. Additive - an older client ignores an unknown key.
   */
  parent_phone: z.string().nullable(),
  avatar_url: z.string().nullable(),
  role: UserRole,
  is_active: z.boolean(),
  is_verified: z.boolean(),
  /**
   * Preview mode: this account sees features that are deployed but not released. Additive —
   * every existing client ignores an unknown key, and mobile's MeResponse is a separate type
   * that does not carry it.
   */
  is_preview: z.boolean(),
  personal_code: z.string(),
  /**
   * When this pupil took the free week, or null if they never have. Additive, for the same
   * reason `is_preview` above is: unknown keys are ignored by every existing client.
   *
   * It is on the *user* rather than on a code because that is where the cap lives — a pupil is
   * minted one trial code per mock sitting and may spend exactly one of them, for life. Admin
   * screens read it to answer "has this account had its week yet", which no promo row can
   * answer on its own once there are thirteen of them.
   */
  trial_redeemed_at: z.string().nullable(),
  last_login_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  /**
   * Where the pupil lives and studies, as a sale by hand writes it down - free text, filled when
   * an admin records a sale (POST /orders/manual). Appended rather than placed with the profile
   * fields so the key order older clients were written against does not move.
   */
  region: z.string().nullable(),
  district: z.string().nullable(),
  school_or_center: z.string().nullable(),
  /**
   * When this pupil was given the 24-hour entry trial, or null if they never have been. The raw
   * column, like `trial_redeemed_at`; appended for the same reason the three above are. The
   * website's dashboard reads it to tell the pupil their free hours have started.
   */
  entry_trial_at: z.string().nullable(),
});
export type UserResponse = z.infer<typeof UserResponse>;

/** schemas/user.py SubscriptionResponse */
export const SubscriptionInfo = z.object({
  id: z.number().int(),
  plan: SubscriptionPlan,
  status: SubscriptionStatus,
  starts_at: z.string().nullable(),
  expires_at: z.string().nullable(),
});
export type SubscriptionInfo = z.infer<typeof SubscriptionInfo>;

export const UserWithSubscription = UserResponse.extend({
  subscription: SubscriptionInfo.nullable(),
});
export type UserWithSubscription = z.infer<typeof UserWithSubscription>;

export const UserUpdate = z.object({
  full_name: z.string().max(255).nullable().optional(),
  phone: z.string().max(50).nullable().optional(),
  /** So a pupil who registered without one can supply it later, from the share card or profile. */
  parent_phone: z.string().max(50).nullable().optional(),
  avatar_url: z.string().max(500).nullable().optional(),
});
export type UserUpdate = z.infer<typeof UserUpdate>;

export const UserAdminUpdate = UserUpdate.extend({
  email: Email.optional(),
  role: UserRole.optional(),
  is_active: PyBool.optional(),
  is_verified: PyBool.optional(),
  is_preview: PyBool.optional(),
});
export type UserAdminUpdate = z.infer<typeof UserAdminUpdate>;

/** schemas/user.py UserCreate = UserBase (email + three optional strings) + password/role/flags */
export const UserCreate = z.object({
  email: Email,
  full_name: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  avatar_url: z.string().nullable().optional(),
  password: passwordSchema,
  role: UserRole.default("student"),
  is_active: PyBool.default(true),
  is_verified: PyBool.default(false),
});
export type UserCreate = z.infer<typeof UserCreate>;

export const UserListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().optional(),
  role: UserRole.optional(),
  is_active: queryBool,
  /**
   * Preview mode. Additive and absent by default, so every existing caller keeps getting the
   * whole roster; `?is_preview=true` is how Admin — Testers asks for only the testers.
   */
  is_preview: queryBool,
});
export type UserListQuery = z.infer<typeof UserListQuery>;

export const UserListResponse = z.object({
  items: z.array(UserResponse),
  total: z.number().int(),
  page: z.number().int(),
  page_size: z.number().int(),
  total_pages: z.number().int(),
});
export type UserListResponse = z.infer<typeof UserListResponse>;

/** GET /users/all — the compact admin list. */
export const UserAllItem = z.object({
  id: z.number().int(),
  full_name: z.string(),
  email: z.string(),
  phone: z.string(),
  role: z.string(),
  is_active: z.boolean(),
  created_at: z.string().nullable(),
});
export type UserAllItem = z.infer<typeof UserAllItem>;

/**
 * POST /users/grant-subscription — the manual counterpart to the Payme callback.
 *
 * Access is sold in person at least as often as it is sold online, and until now the only two
 * writes that could produce a paid subscription were both Payme callbacks, so there was no way
 * to hand out what was already paid for at the desk.
 *
 * `expires_at` takes what the admin's date picker sends — a bare `"2026-12-31"` is read as that
 * day at midnight UTC. Null or absent means the grant never expires. `plan: "free"` is how a
 * grant is taken back: it is the same row, demoted, which is exactly what the premium gate reads.
 */
export const SubscriptionGrantRequest = z.object({
  email: Email,
  plan: SubscriptionPlan.default("premium"),
  expires_at: pyDatetime(),
});
export type SubscriptionGrantRequest = z.infer<typeof SubscriptionGrantRequest>;

/**
 * POST /users/generate-accounts — a stack of ready-made logins for a class.
 *
 * Plenty of the pupils this platform is sold to cannot work a sign-up form, so the centre signs
 * them up: `1@satecosystem.com`, `2@satecosystem.com`, and so on, all sharing one password that
 * gets written on the board. The numbering continues from the highest ever issued on that
 * domain — including batches whose accounts were later deleted — so an address handed out once
 * is never handed out again.
 *
 * `password` is the ordinary `passwordSchema`: an account made this way is no weaker than one a
 * pupil makes for themselves, and the admin picks something they are willing to say out loud.
 * Left out, the server picks one (`generateTemporaryPassword`). There is no shared default: a
 * default printed in the page's source is the password of every batch that kept it. Whitespace
 * is refused because the list is copied out as tab-separated text and read off a board, and a
 * space nobody can see is a login nobody can type.
 */
export const GENERATED_ACCOUNT_DEFAULT_DOMAIN = "satecosystem.com";

export const AccountGenerateRequest = z.object({
  count: z.number().int().min(1).max(500),
  /**
   * Bare hostname. It is a label on an address that will never receive mail, not an MX lookup,
   * but it must still make an address login's `Email` accepts - otherwise the batch is a list of
   * accounts nobody can sign in to. The regex gives the readable message; the refine is the
   * rule. 240 leaves room for a nine-digit number and the @ inside users.email's 255.
   */
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Domain must look like satecosystem.com")
    .max(240)
    .refine((d) => Email.safeParse(`1@${d}`).success, "Domain must look like satecosystem.com")
    .default(GENERATED_ACCOUNT_DEFAULT_DOMAIN),
  password: passwordSchema.refine((p) => !/\s/.test(p), "Password must not contain spaces").nullish(),
  label: z.string().trim().max(200).nullable().default(null),
});
export type AccountGenerateRequest = z.infer<typeof AccountGenerateRequest>;

/**
 * What became of a batch's addresses since they were issued, looked up by exact address the way
 * login looks them up.
 *
 * `missing` is an issued address with no account behind it now - deleted, or renamed. The other
 * three count accounts that exist. `password_changed` counts accounts whose hash differs from
 * the one most of the batch shares: every account in a batch starts on the same hash string, so
 * this is exact until more than half of a batch has changed theirs. It says nothing about whether
 * the shared password still works - `check:generated-accounts` verifies that with bcrypt.
 */
export const GeneratedBatchHealth = z.object({
  found: z.number().int(),
  missing: z.number().int(),
  inactive: z.number().int(),
  never_logged_in: z.number().int(),
  password_changed: z.number().int(),
});
export type GeneratedBatchHealth = z.infer<typeof GeneratedBatchHealth>;

/** One past generation, as the admin page lists and re-copies it. */
export const GeneratedAccountBatch = z.object({
  id: z.number().int(),
  label: z.string().nullable(),
  domain: z.string(),
  password: z.string(),
  first_number: z.number().int(),
  last_number: z.number().int(),
  emails: z.array(z.string()),
  count: z.number().int(),
  created_by_name: z.string().nullable(),
  created_at: z.string(),
  health: GeneratedBatchHealth,
});
export type GeneratedAccountBatch = z.infer<typeof GeneratedAccountBatch>;

export const BroadcastRequest = z.object({
  subject: z.string().max(200),
  body: z.string().max(20000),
});
export type BroadcastRequest = z.infer<typeof BroadcastRequest>;

/**
 * GET /users/parent-contacts — one row per pupil who has a guardian's number on file and has
 * finished at least one mock sat under a sitting code, carrying the link for that sitting.
 *
 * It exists so a counsellor can copy a number and a link into an SMS. Nothing on the platform
 * sends that message; a school's own phone does, which is why this is a table and not a job.
 *
 * `share_state` is the whole reason the URL can be null: a pupil may turn their link off, and a
 * link older than the share window has lapsed on its own. Both cases still list the pupil —
 * hiding the row would read as "this child never sat one".
 */
export const ParentContactRow = z.object({
  user_id: z.number().int(),
  full_name: z.string().nullable(),
  email: z.string(),
  /** The pupil's own number, shown so a counsellor can tell two families apart. */
  phone: z.string().nullable(),
  parent_phone: z.string(),
  attempt_id: z.number().int(),
  test_title: z.string(),
  completed_at: z.string().nullable(),
  total_score: z.number().int().nullable(),
  share_url: z.string().nullable(),
  share_state: z.enum(["live", "revoked", "expired"]),
});
export type ParentContactRow = z.infer<typeof ParentContactRow>;

/**
 * DELETE /users/me — a pupil closing their own account.
 *
 * The password is the confirmation, and it is required rather than polite. The row is really
 * deleted, not flagged, and it takes the pupil's attempts, scores and whatever access they have
 * paid for with it; an unlocked phone left on a desk should not be enough to end all of that.
 */
export const AccountDeleteRequest = z.object({
  password: z.string().min(1),
});
export type AccountDeleteRequest = z.infer<typeof AccountDeleteRequest>;

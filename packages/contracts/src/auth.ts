import { z } from "zod";
import { Email } from "./common";

/**
 * Password rules — identical to backend/app/schemas/user.py `validate_password`
 * (messages are reproduced verbatim so the 422 bodies match).
 */
export const PASSWORD_RULES = [
  {
    test: (p: string) => /[A-Z]/.test(p),
    message: "Password must contain at least one uppercase letter",
  },
  {
    test: (p: string) => /[a-z]/.test(p),
    message: "Password must contain at least one lowercase letter",
  },
  {
    test: (p: string) => /[0-9]/.test(p),
    message: "Password must contain at least one digit",
  },
] as const;

/**
 * Pydantic runs Field(min_length/max_length) first and only calls the @field_validator when
 * they pass, so a too-short password yields exactly one issue. `abort: true` gives Zod the
 * same short-circuit.
 */
export const passwordSchema = z
  .string()
  .min(8, { abort: true })
  .max(72, { abort: true })
  .superRefine((value, ctx) => {
    for (const rule of PASSWORD_RULES) {
      if (!rule.test(value)) {
        ctx.addIssue({ code: "custom", message: rule.message });
        return;
      }
    }
  });

export const UserRegister = z.object({
  email: Email,
  password: passwordSchema,
  full_name: z.string().min(1).max(255),
  /**
   * Optional on the wire, required in the web form - the same asymmetry as parent_phone below.
   * The store builds label it "Phone (optional)" and leave it out when blank, so requiring it
   * here answered those registrations with a 422 that read only "Field required".
   */
  phone: z.string().min(7).max(50).optional(),
  /**
   * The guardian's number, for the SMS a counsellor sends with a mock result.
   *
   * `.optional()` on the wire and required in the web form, and that asymmetry is deliberate.
   * mobile/services/auth.ts types register as exactly { email, password, full_name, phone } and
   * mobile/lib/axios.ts points the shipped binary at production, so requiring it here would
   * answer every registration from the App Store build with a 422 naming a field that app has
   * no input for - permanently, and unfixable by any server change until a new binary clears
   * review. Mandatory means mandatory in the two places the platform controls: the Angular form
   * and the share card on the results page.
   */
  parent_phone: z.string().min(7).max(50).optional(),
  /**
   * The code a landing-page guest was given when they paid before having an account. Present,
   * the new account starts on the plan that was paid for; a code that is unknown, unpaid or
   * already used refuses the registration rather than creating a free account by surprise.
   */
  claim_code: z.string().max(32).optional(),
});
export type UserRegister = z.infer<typeof UserRegister>;

/**
 * The address is trimmed before it is checked. A pupil copying `17@satecosystem.com ` off a board
 * or out of a spreadsheet brings the space along, and the 422 that earned read exactly like "no
 * such account". Trimming only ever accepts more: a stored address never carries one.
 */
export const UserLogin = z.object({
  email: z.string().trim().pipe(Email),
  password: z.string(),
});
export type UserLogin = z.infer<typeof UserLogin>;

export const TokenResponse = z.object({
  access_token: z.string(),
  token_type: z.literal("bearer"),
  expires_in: z.number().int(),
  refresh_token: z.string().nullable().optional(),
});
export type TokenResponse = z.infer<typeof TokenResponse>;

/**
 * FastAPI declares the body as `TokenRefreshRequest | None`: web sends no body (cookie),
 * mobile sends {refresh_token}. When a body *is* sent the field is required (`{}` → 422).
 */
export const TokenRefreshRequest = z.object({
  refresh_token: z.string(),
});
export type TokenRefreshRequest = z.infer<typeof TokenRefreshRequest>;

export const PasswordChangeRequest = z.object({
  current_password: z.string(),
  new_password: passwordSchema,
});
export type PasswordChangeRequest = z.infer<typeof PasswordChangeRequest>;

export const ForgotPasswordRequest = z.object({
  email: z.string().trim().pipe(Email),
});
export type ForgotPasswordRequest = z.infer<typeof ForgotPasswordRequest>;

export const ResetPasswordRequest = z.object({
  token: z.string(),
  new_password: passwordSchema,
});
export type ResetPasswordRequest = z.infer<typeof ResetPasswordRequest>;

/** GET /auth/me — a hand-built dict in auth.py, not a Pydantic model. */
export const MeResponse = z.object({
  id: z.number().int(),
  email: z.string(),
  full_name: z.string().nullable(),
  phone: z.string().nullable(),
  role: z.string(),
  is_active: z.boolean(),
  is_verified: z.boolean(),
  total_points: z.number().int(),
  level: z.number().int(),
  subscription_plan: z.string(),
  avatar_url: z.string().nullable(),
});
export type MeResponse = z.infer<typeof MeResponse>;

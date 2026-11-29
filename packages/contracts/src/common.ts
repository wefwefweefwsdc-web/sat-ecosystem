import { z } from "zod";

/** Mirrors backend/app/schemas/base.py MessageResponse */
export const MessageResponse = z.object({
  message: z.string(),
  success: z.boolean().default(true),
});
export type MessageResponse = z.infer<typeof MessageResponse>;

/** Mirrors PaginatedResponse — the concrete `items` type is added per endpoint. */
export const PaginationMeta = z.object({
  total: z.number().int(),
  page: z.number().int(),
  page_size: z.number().int(),
  total_pages: z.number().int(),
});
export type PaginationMeta = z.infer<typeof PaginationMeta>;

/**
 * FastAPI's default error envelope. Every error the old backend actually emits
 * looks like {"detail": "..."} (HTTPException) or {"detail": [ValidationIssue...]} (422).
 */
export const ValidationIssue = z.object({
  type: z.string(),
  loc: z.array(z.union([z.string(), z.number()])),
  msg: z.string(),
  input: z.unknown().optional(),
});
export type ValidationIssue = z.infer<typeof ValidationIssue>;

export const ErrorResponse = z.object({
  detail: z.union([z.string(), z.array(ValidationIssue)]),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

/**
 * Pydantic's EmailStr (email-validator) returns the *normalized* address: the domain is
 * lower-cased, the local part is kept. Accounts were stored that way, so we do the same.
 */
export const Email = z.email().transform((value) => {
  const at = value.lastIndexOf("@");
  return at < 0
    ? value
    : value.slice(0, at) + "@" + value.slice(at + 1).toLowerCase();
});

/**
 * Pydantic's *lax* boolean, which is what every `bool` field on the FastAPI side accepts.
 * `z.boolean()` only takes a real boolean, so a client that sends `1`, `"true"` or `"yes"`
 * gets a 422 from Hono where FastAPI happily stores `true`. Verified against the running
 * backend, value by value:
 *
 *   bool                         -> itself
 *   "1" "on" "t" "true" "y" "yes"  (any case, **not** trimmed) -> true
 *   "0" "off" "f" "false" "n" "no"                             -> false
 *   any other string             -> 422 bool_parsing
 *   0 / 1 (and 0.0 / 1.0)        -> false / true
 *   any other whole number       -> 422 bool_parsing
 *   a number with a fraction     -> 422 bool_type
 *   null, list, object           -> 422 bool_type
 *
 * JSON gives JavaScript no way to tell `2` from `2.0`, so both take the integer branch;
 * Python sees a float for the second. Nothing a real client sends lands in that gap.
 *
 * Always wrap it in `.default(...)`, `.optional()` or `.nullable()` the way the Python field
 * is declared — like `z.unknown()`, a bare `PyBool` would let an absent key through.
 */
const BOOL_TRUE = new Set(["1", "on", "t", "true", "y", "yes"]);
const BOOL_FALSE = new Set(["0", "off", "f", "false", "n", "no"]);

const boolParsing = { pydantic: "bool_parsing" } as const;
const boolType = { pydantic: "bool_type" } as const;

export const PyBool = z
  .unknown()
  .superRefine((value, ctx) => {
    if (typeof value === "boolean") return;
    if (value === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Field required",
        params: { pydantic: "missing" },
      });
      return;
    }
    if (typeof value === "string") {
      const lower = value.toLowerCase();
      if (BOOL_TRUE.has(lower) || BOOL_FALSE.has(lower)) return;
      ctx.addIssue({
        code: "custom",
        message: "Input should be a valid boolean, unable to interpret input",
        params: boolParsing,
      });
      return;
    }
    if (typeof value === "number" && Number.isInteger(value)) {
      if (value === 0 || value === 1) return;
      ctx.addIssue({
        code: "custom",
        message: "Input should be a valid boolean, unable to interpret input",
        params: boolParsing,
      });
      return;
    }
    ctx.addIssue({
      code: "custom",
      message: "Input should be a valid boolean",
      params: boolType,
    });
  })
  .transform((value) => {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") return BOOL_TRUE.has(value.toLowerCase());
    return value === 1;
  });

export const UserRole = z.enum([
  "student",
  "teacher",
  "admin",
  "head_counselor",
  "cashier",
  "offline_teacher",
  "manager",
  "head_manager",
  "checker",
]);
export type UserRole = z.infer<typeof UserRole>;

export const SubscriptionPlan = z.enum(["free", "basic", "premium"]);
export type SubscriptionPlan = z.infer<typeof SubscriptionPlan>;

export const SubscriptionStatus = z.enum([
  "active",
  "expired",
  "cancelled",
  "pending",
]);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatus>;

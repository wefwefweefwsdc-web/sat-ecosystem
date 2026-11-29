/**
 * Sales made by hand: an admin records a cash, card, bank or Payme-link sale in the panel, and
 * reads the ledger that holds those sales next to the rows imported from the "Manual selling"
 * sheet (api/src/modules/manualSales).
 *
 * New with the admin panel's sale form, so nothing here has a Python original to match. The
 * custom messages are in Uzbek because the operators who read them are; Zod's own messages
 * (lengths, types) stay as they are everywhere else in the API.
 */
import { z } from "zod";
import { Email } from "./common";
import { pyDate } from "./datetime";
import { normalizePhone } from "./phone";
import { queryInt, queryIntDefault, queryPattern } from "./query";

export const ManualSalePlan = z.enum(["basic", "premium"]);
export type ManualSalePlan = z.infer<typeof ManualSalePlan>;

export const ManualSaleMethod = z.enum(["cash", "card", "bank", "payme"]);
export type ManualSaleMethod = z.infer<typeof ManualSaleMethod>;

/** The longest window one sale may open: three years and a little, for a sale paid far ahead. */
export const MANUAL_SALE_MAX_DAYS = 1100;

/**
 * The largest value an `integer` column holds. postgres-js binds a JS number untyped, so Postgres
 * reads it as the column's int4 and a larger one is SQLSTATE 22003 - a 500, not a 422.
 */
const INT4_MAX = 2_147_483_647;

/** Postgres has no year 0: `'0000-01-01'::date` is 22008, though the ISO pattern allows it. */
const yearZero = (date: string) => date.startsWith("0000-");

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Blank is absent: a form sends `""` for a field nobody filled. */
function optionalText(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));
}

/**
 * A phone number as the sheet stores it - digits, country code first, no `+` - or null when
 * none was given. Anything `normalizePhone` cannot read is refused here rather than stored.
 */
function phoneField() {
  return z
    .string()
    .max(50)
    .nullish()
    .transform((raw, ctx) => {
      if (raw == null || raw.trim() === "") return null;
      const phone = normalizePhone(raw);
      if (phone === null) {
        ctx.addIssue({
          code: "custom",
          message: "Telefon raqami noto'g'ri: 9 ta raqam, 998 bilan 12 ta yoki xalqaro raqam kiriting",
        });
        return z.NEVER;
      }
      return phone;
    });
}

const EmailField = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? null : v),
  z.string().trim().max(255).pipe(Email).nullish(),
);

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * `POST /orders/manual`. `CreateManualSaleSchema` below is the same schema under the story's
 * name.
 *
 * `request_id` is minted once when the sale dialog opens and sent again on every retry of that
 * dialog, so a retry after a lost response finds the sale it already made.
 *
 * A new pupil needs an email (users.email is NOT NULL, and it is their login) and a phone; an
 * existing one is named by `user_id`, and their email is never changed by a sale.
 */
export const ManualSaleCreate = z
  .object({
    request_id: z.uuid(),
    is_new_user: z.boolean(),
    user_id: z.number().int().positive().max(INT4_MAX).nullish(),
    full_name: z.string().trim().min(1).max(255),
    phone: phoneField(),
    phone_2: phoneField(),
    email: EmailField,
    region: optionalText(100),
    district: optionalText(100),
    school_or_center: optionalText(255),
    plan: ManualSalePlan,
    amount_uzs: z.number().int().min(1).max(100_000_000),
    payment_method: ManualSaleMethod,
    receipt_or_transaction_id: optionalText(255),
    promo_code: optionalText(100),
    start_date: pyDate(),
    end_date: pyDate(),
  })
  .superRefine((v, ctx) => {
    const missing = (field: string) =>
      ctx.addIssue({ code: "custom", message: "Field required", path: [field], params: { pydantic: "missing" } });

    if (v.start_date === null) missing("start_date");
    if (v.end_date === null) missing("end_date");
    // `pyDate` also takes a JSON number as a timestamp, and one far enough out is `+010000-01-01`:
    // a date the `::date` cast refuses, as it does year 0. Either is a 422 here, not a 500 there.
    let datesUsable = true;
    for (const field of ["start_date", "end_date"] as const) {
      const date = v[field];
      if (date === null) continue;
      if (yearZero(date)) {
        datesUsable = false;
        ctx.addIssue({ code: "custom", message: "Input should be a valid date, year 0 does not exist", path: [field] });
      } else if (!ISO_DATE.test(date)) {
        datesUsable = false;
        ctx.addIssue({ code: "custom", message: "Input should be a valid date, year must be 1 to 9999", path: [field] });
      }
    }
    if (datesUsable && v.start_date !== null && v.end_date !== null) {
      const days = daysBetween(v.start_date, v.end_date);
      if (days < 0) {
        ctx.addIssue({
          code: "custom",
          message: "Tugash sanasi boshlanish sanasidan oldin bo'lishi mumkin emas",
          path: ["end_date"],
        });
      } else if (days > MANUAL_SALE_MAX_DAYS) {
        ctx.addIssue({
          code: "custom",
          message: `Bir sotuv ko'pi bilan ${MANUAL_SALE_MAX_DAYS} kunga ochiladi`,
          path: ["end_date"],
        });
      }
    }

    if (v.is_new_user) {
      if (v.email == null) missing("email");
      if (v.phone === null) missing("phone");
      if (v.user_id != null) {
        ctx.addIssue({
          code: "custom",
          message: "Yangi o'quvchi uchun user_id yuborilmaydi",
          path: ["user_id"],
        });
      }
    } else if (v.user_id == null) {
      missing("user_id");
    }
  });
export type ManualSaleCreate = z.infer<typeof ManualSaleCreate>;

/** The backend story's name for the same schema. */
export const CreateManualSaleSchema = ManualSaleCreate;

// ---------------------------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------------------------

/**
 * An optional choice from a fixed list. Blank is absent, so a filter select left on "all" can
 * send an empty value; anything else off the list is a 422, as `queryPattern` answers one.
 */
function queryOneOf<const T extends readonly string[]>(values: T) {
  const pattern = `^(${values.join("|")})$`;
  return z
    .string()
    .optional()
    .transform((value, ctx): T[number] | undefined => {
      if (value === undefined || value === "") return undefined;
      if (!(values as readonly string[]).includes(value)) {
        ctx.addIssue({
          code: "custom",
          message: `String should match pattern '${pattern}'`,
          params: { pydantic: "string_pattern_mismatch", ctx: { pattern } },
        });
        return z.NEVER;
      }
      return value;
    });
}

function queryText() {
  return z
    .string()
    .max(100)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : undefined));
}

function queryDate() {
  return z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === "") return undefined;
      const ms = Date.parse(`${value}T00:00:00Z`);
      if (
        !ISO_DATE.test(value) ||
        yearZero(value) ||
        Number.isNaN(ms) ||
        new Date(ms).toISOString().slice(0, 10) !== value
      ) {
        ctx.addIssue({
          code: "custom",
          message: "Input should be a valid date in the format YYYY-MM-DD",
          params: { pydantic: "date_parsing" },
        });
        return z.NEVER;
      }
      return value;
    });
}

export const MANUAL_SALE_SORTS = ["recorded_on", "starts_on", "ends_on", "amount_uzs", "full_name", "created_at"] as const;
export type ManualSaleSort = (typeof MANUAL_SALE_SORTS)[number];

export const MANUAL_SALE_DATE_FIELDS = ["recorded_on", "starts_on", "ends_on", "registered_on"] as const;
export type ManualSaleDateField = (typeof MANUAL_SALE_DATE_FIELDS)[number];

/**
 * `GET /orders/manual`. `payment_method` and `plan` match a code worked out from the free text
 * both sources carry (`payment_method_code`, `plan_code` on each row), so "Naqd" in the sheet
 * and a panel sale's cash are one filter.
 */
export const ManualSaleListQuery = z.object({
  source: queryPattern<"all" | "admin_panel" | "sheet">("^(all|admin_panel|sheet)$", "all"),
  payment_method: queryOneOf(["cash", "card", "bank", "payme", "other"] as const),
  plan: queryOneOf(["basic", "premium", "other"] as const),
  payment_status: queryText(),
  region: queryText(),
  district: queryText(),
  school: queryText(),
  operator_id: queryInt({ ge: 1, le: INT4_MAX }),
  user_id: queryInt({ ge: 1, le: INT4_MAX }),
  amount_min: queryInt({ ge: 0, le: INT4_MAX }),
  amount_max: queryInt({ ge: 0, le: INT4_MAX }),
  date_field: queryPattern<ManualSaleDateField>("^(recorded_on|starts_on|ends_on|registered_on)$", "recorded_on"),
  date_from: queryDate(),
  date_to: queryDate(),
  search: queryText(),
  sort: queryPattern<ManualSaleSort>("^(recorded_on|starts_on|ends_on|amount_uzs|full_name|created_at)$", "recorded_on"),
  order: queryPattern<"asc" | "desc">("^(asc|desc)$", "desc"),
  // Unbounded, a page far enough out made an OFFSET postgres-js writes as `2.5e+21`: 22P02, a
  // 500. int4 is the bound every other integer in this query has.
  page: queryIntDefault(1, { ge: 1, le: INT4_MAX }),
  page_size: queryIntDefault(25, { ge: 1, le: 100 }),
});
export type ManualSaleListQuery = z.infer<typeof ManualSaleListQuery>;

export type ManualSaleMethodCode = ManualSaleMethod | "other";
export type ManualSalePlanCode = ManualSalePlan | "other";

/** One ledger row, from either source. */
export interface ManualSaleRow {
  id: number;
  /** `W-12` for a panel sale, the sheet's own row number for an imported one. */
  label: string;
  source: string;
  is_panel: boolean;
  sheet_row: number;
  user_id: number | null;
  operator_id: number | null;
  full_name: string | null;
  phone: string | null;
  phone_2: string | null;
  email: string | null;
  registered_on: string | null;
  region: string | null;
  district: string | null;
  school: string | null;
  plan_name: string | null;
  plan_code: ManualSalePlanCode;
  amount_uzs: number | null;
  payment_method: string | null;
  payment_method_code: ManualSaleMethodCode;
  payment_status: string | null;
  starts_on: string | null;
  ends_on: string | null;
  recorded_by_name: string | null;
  promo_code: string | null;
  /** The panel's receipt or transaction id, or the sheet's note, which is where the sheet kept it. */
  receipt: string | null;
  recorded_on: string | null;
  created_at: string;
  created_account: boolean;
  /** The pupil closed their account: the name, numbers, address and receipt are gone. */
  personal_data_removed: boolean;
}

export interface ManualSaleList {
  items: ManualSaleRow[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  /** Sums over every row the filters match, not only this page. */
  totals: { amount_uzs: number; admin_panel_uzs: number; sheet_uzs: number };
}

export interface ManualSaleCredentials {
  email: string;
  /** Shown to the operator once. Never stored in plain text, never logged. */
  temporary_password: string;
}

export interface ManualSaleSubscription {
  plan: string;
  status: string;
  starts_at: string | null;
  expires_at: string | null;
}

export interface ManualSaleCreateResult {
  sale: ManualSaleRow;
  /** True when this request_id had already made its sale: nothing new was written. */
  replayed: boolean;
  /** Only on the request that created the account. */
  credentials: ManualSaleCredentials | null;
  subscription: ManualSaleSubscription | null;
}

/** The structured `detail` of a 409 from `POST /orders/manual`. */
export type ManualSaleConflictCode = "EMAIL_TAKEN" | "PHONE_TAKEN" | "ALREADY_UNLIMITED" | "TIER_CONFLICT" | "OVERLAP";

export interface ManualSaleConflict {
  code: ManualSaleConflictCode;
  message: string;
  existing_user_id?: number;
  current_expires_at?: string;
  /** For OVERLAP: the first day after the pupil's current time runs out. */
  suggested_start?: string;
}

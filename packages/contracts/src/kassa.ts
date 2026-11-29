/**
 * The Kassa: the cashier's ledger of payments taken by channel - online, offline group, books -
 * in so'm or dollars (api/src/modules/kassa, the /kassa page). A payment here grants nothing:
 * access comes from `subscriptions` alone, and a sale that opens access is a manual sale
 * (manualSales.ts).
 *
 * New with the cashier role, so nothing here has a Python original to match. The custom
 * messages are in Uzbek because the cashiers who read them are; Zod's own messages (lengths,
 * types) stay as they are everywhere else in the API.
 */
import { z } from "zod";
import { pyDate } from "./datetime";
import { normalizePhone } from "./phone";
import { queryIntDefault, queryPattern } from "./query";

export const KASSA_CHANNELS = ["online", "offline", "books"] as const;
export const KassaChannel = z.enum(KASSA_CHANNELS);
export type KassaChannel = z.infer<typeof KassaChannel>;

export const KASSA_CURRENCIES = ["UZS", "USD"] as const;
export const KassaCurrency = z.enum(KASSA_CURRENCIES);
export type KassaCurrency = z.infer<typeof KassaCurrency>;

/** `payme` covers Click too: the page labels it "Payme / Click", as the cashiers say it. */
export const KASSA_METHODS = ["cash", "card", "transfer", "payme"] as const;
export const KassaMethod = z.enum(KASSA_METHODS);
export type KassaMethod = z.infer<typeof KassaMethod>;

/** Calendar windows in Tashkent time: today, the last 7 days with today, this month, ever. */
export const KASSA_PERIODS = ["today", "week", "month", "all"] as const;
export type KassaPeriod = (typeof KASSA_PERIODS)[number];

/** NUMERIC(14,2) holds twelve digits before the point: the amount must stay below this. */
export const KASSA_AMOUNT_LIMIT = 1e12;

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
 * A phone number as the manual-sales ledger stores it - digits, country code first, no `+` - or
 * null when none was given. Anything `normalizePhone` cannot read is refused here rather than
 * stored, so a search by digits finds the same payer whichever way the number was typed.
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

/**
 * At most two decimals, read off the number as JSON wrote it. A float test (`v * 100` against its
 * rounding) refuses honest amounts near the limit, where a double no longer holds the cents
 * exactly; `String(v)` is the shortest form that round-trips, so it shows the digits that were sent.
 */
const TWO_DECIMALS = /^\d+(\.\d{1,2})?$/;

/**
 * Money as the column stores it: above zero, below twelve digits, at most two decimals (tiyin or
 * cents). Zod's own `.positive()` would be reported as "greater than or equal to 0", which is the
 * one thing it does not mean, so the bounds are written out as the issues Pydantic would raise.
 */
function amountField() {
  return z.number().superRefine((v, ctx) => {
    if (v <= 0) {
      ctx.addIssue({
        code: "custom",
        message: "Input should be greater than 0",
        params: { pydantic: "greater_than", ctx: { gt: 0 } },
      });
    } else if (v >= KASSA_AMOUNT_LIMIT) {
      ctx.addIssue({
        code: "custom",
        message: `Input should be less than ${KASSA_AMOUNT_LIMIT}`,
        params: { pydantic: "less_than", ctx: { lt: KASSA_AMOUNT_LIMIT } },
      });
    } else if (!TWO_DECIMALS.test(String(v))) {
      ctx.addIssue({ code: "custom", message: "Summada verguldan keyin ko'pi bilan 2 ta raqam bo'ladi" });
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Recording a payment
// ---------------------------------------------------------------------------------------------

export const KassaPaymentCreate = z
  .object({
    /** Generated once per filled form and reused on a retry, so a retried save is one payment. */
    request_id: z.uuid(),
    channel: KassaChannel,
    product: optionalText(255),
    student_name: z.string().trim().min(1).max(255),
    phone: phoneField(),
    manager_name: z.string().trim().min(1).max(255),
    amount: amountField(),
    currency: KassaCurrency,
    method: KassaMethod,
    paid_on: pyDate(),
    note: optionalText(2000),
  })
  .superRefine((v, ctx) => {
    if (v.paid_on === null) {
      ctx.addIssue({ code: "custom", message: "Field required", path: ["paid_on"], params: { pydantic: "missing" } });
      return;
    }
    // `pyDate` also takes a JSON number as a timestamp, and one far enough out is `+010000-01-01`:
    // a date the `::date` cast refuses, as it does year 0. Either is a 422 here, not a 500 there.
    if (yearZero(v.paid_on)) {
      ctx.addIssue({ code: "custom", message: "Input should be a valid date, year 0 does not exist", path: ["paid_on"] });
    } else if (!ISO_DATE.test(v.paid_on)) {
      ctx.addIssue({ code: "custom", message: "Input should be a valid date, year must be 1 to 9999", path: ["paid_on"] });
    }
  });
export type KassaPaymentCreate = z.infer<typeof KassaPaymentCreate>;

// ---------------------------------------------------------------------------------------------
// Reading the ledger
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

function queryText(max: number) {
  return z
    .string()
    .max(max)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : undefined));
}

const period = () => queryPattern<KassaPeriod>("^(today|week|month|all)$", "month");

export const KassaSummaryQuery = z.object({ period: period() });
export type KassaSummaryQuery = z.infer<typeof KassaSummaryQuery>;

export const KassaListQuery = z.object({
  period: period(),
  /** Student, phone (by digits, 4 or more), product or note. */
  search: queryText(100),
  channel: queryOneOf(KASSA_CHANNELS),
  /** Exact manager name, as the summary lists them. */
  manager: queryText(255),
  // Unbounded, a page far enough out made an OFFSET postgres-js writes as `2.5e+21`: 22P02, a
  // 500. int4 is the bound every other integer in this query has.
  page: queryIntDefault(1, { ge: 1, le: INT4_MAX }),
  page_size: queryIntDefault(50, { ge: 1, le: 200 }),
});
export type KassaListQuery = z.infer<typeof KassaListQuery>;

export const KassaExportQuery = z.object({ period: period() });
export type KassaExportQuery = z.infer<typeof KassaExportQuery>;

export interface KassaPayment {
  id: number;
  channel: KassaChannel;
  product: string | null;
  student_name: string;
  /** Digits, country code first, no `+`. */
  phone: string | null;
  manager_name: string;
  amount: number;
  currency: KassaCurrency;
  method: KassaMethod;
  /** `YYYY-MM-DD`, the day the money was taken. */
  paid_on: string;
  note: string | null;
  /** The account that recorded it; null once that account is deleted. */
  created_by_id: number | null;
  created_by_name: string | null;
  created_at: string;
}

export interface KassaPaymentList {
  items: KassaPayment[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

/** Sums are kept per currency and never converted: so'm and dollars are added up separately. */
export interface KassaSums {
  count: number;
  uzs: number;
  usd: number;
}

export interface KassaChannelSums extends KassaSums {
  channel: KassaChannel;
}

export interface KassaManagerSums extends KassaSums {
  manager_name: string;
}

export interface KassaSummary {
  period: KassaPeriod;
  /** First day of the window (`YYYY-MM-DD`), null for `all`. */
  since: string | null;
  /** Today in Tashkent, the day the window ends. */
  today: string;
  /** Always all three channels, in `KASSA_CHANNELS` order, zeros included. */
  channels: KassaChannelSums[];
  total: KassaSums;
  /** Most payments first, then by name. */
  managers: KassaManagerSums[];
  /** Every manager name on any payment, for the form's suggestions and the journal's filter. */
  known_managers: string[];
}

export interface KassaCreateResult {
  payment: KassaPayment;
  /** True when this request id was already saved: nothing new was recorded. */
  replayed: boolean;
}

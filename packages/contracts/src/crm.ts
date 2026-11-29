/**
 * The CRM (api/src/modules/crm, the /kassa pages), which replaces the cashier's journal.
 *
 * A pupil has a balance in so'm. A top-up adds to it and is the kassa's income; a purchase spends
 * it, opens what the product grants (a website plan for N months, a Telegram group with a real
 * teacher), and is the sale. Balance = top-ups - purchases. Everything is in so'm, whole numbers.
 *
 * Who sees what: a manager sees every pupil (so nobody is entered twice) but only their own money;
 * the head manager, a cashier and an admin see all of it. Only the head manager and an admin set
 * prices, and the two products with a `tier` are the website's own Standard and Pro - their price
 * is what Payme charges. Only an admin deletes a ledger row.
 *
 * Custom messages are in Uzbek because the managers who read them are.
 */
import { z } from "zod";
import { normalizePhone } from "./phone";
import { queryBool, queryInt, queryIntDefault } from "./query";

const INT4_MAX = 2_147_483_647;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day: `2026-02-30` parses in JS (as 2 March) but is not one. */
function realDay(d: string): boolean {
  if (!ISO_DATE.test(d) || d.startsWith("0000-")) return false;
  const ms = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === d;
}

/** What a manager is paid in. `payme` covers Click too. `balance` is only ever a purchase's. */
export const CRM_PAY_METHODS = ["cash", "card", "transfer", "payme"] as const;
export const CrmPayMethod = z.enum(CRM_PAY_METHODS);
export type CrmPayMethod = z.infer<typeof CrmPayMethod>;
export type CrmMethod = CrmPayMethod | "balance";

export const CRM_CHANNELS = ["online", "offline", "books", "other"] as const;
export const CrmChannel = z.enum(CRM_CHANNELS);
export type CrmChannel = z.infer<typeof CrmChannel>;

export const CRM_TRIAL_STATUSES = ["planned", "done", "no_show", "cancelled"] as const;
export const CrmTrialStatus = z.enum(CRM_TRIAL_STATUSES);
export type CrmTrialStatus = z.infer<typeof CrmTrialStatus>;

export type CrmLedgerKind = "topup" | "purchase";
export type CrmPlan = "basic" | "premium";
export type CrmRole = "manager" | "head_manager" | "cashier" | "admin";

/** The largest single amount: ten billion so'm. */
export const CRM_AMOUNT_LIMIT = 10_000_000_000;
/** A product's price: up to a billion. */
export const CRM_PRICE_LIMIT = 1_000_000_000;

/** Blank is absent: a form sends `""` for a field nobody filled. */
function optionalText(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));
}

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

function soms(limit: number) {
  return z
    .number()
    .int("Summa butun so'mda bo'ladi")
    .min(1, "Summa 0 dan katta bo'lishi kerak")
    .max(limit, `Summa ${limit.toLocaleString("en-US").replace(/,/g, " ")} so'mdan oshmaydi`);
}

const isoDate = () =>
  z
    .string()
    .regex(ISO_DATE, "Sana YYYY-MM-DD ko'rinishida bo'ladi")
    .refine(realDay, "Sana noto'g'ri");

const emailField = () =>
  z
    .string()
    .trim()
    .max(255)
    .nullish()
    .transform((v, ctx) => {
      if (!v) return null;
      if (!z.email().safeParse(v).success) {
        ctx.addIssue({ code: "custom", message: "Email noto'g'ri" });
        return z.NEVER;
      }
      return v.toLowerCase();
    });

const idField = () => z.number().int().min(1).max(INT4_MAX);

function queryText(max: number) {
  return z
    .string()
    .max(max)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : undefined));
}

function queryDate() {
  return z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v === "") return undefined;
      if (!realDay(v)) {
        ctx.addIssue({ code: "custom", message: "Sana YYYY-MM-DD ko'rinishida bo'ladi" });
        return z.NEVER;
      }
      return v;
    });
}

function queryOneOf<const T extends readonly string[]>(values: T) {
  return z
    .string()
    .optional()
    .transform((value, ctx): T[number] | undefined => {
      if (value === undefined || value === "") return undefined;
      if (!(values as readonly string[]).includes(value)) {
        ctx.addIssue({ code: "custom", message: `One of: ${values.join(", ")}` });
        return z.NEVER;
      }
      return value;
    });
}

// ---------------------------------------------------------------------------------------------
// Pupils
// ---------------------------------------------------------------------------------------------

export const CrmStudentCreate = z.object({
  /** Generated once per filled form and reused on a retry, so a retried save is one pupil. */
  request_id: z.uuid(),
  full_name: z.string().trim().min(1, "Ism kiritilmagan").max(255),
  phone: phoneField(),
  parent_phone: phoneField(),
  email: emailField(),
  /** Unset: the manager who enters the pupil. Only the head manager may give one to another. */
  manager_id: idField().nullish(),
  source: optionalText(40),
  note: optionalText(2000),
});
export type CrmStudentCreate = z.infer<typeof CrmStudentCreate>;

export const CrmStudentUpdate = z.object({
  full_name: z.string().trim().min(1, "Ism kiritilmagan").max(255).optional(),
  phone: phoneField().optional(),
  parent_phone: phoneField().optional(),
  email: emailField().optional(),
  source: optionalText(40).optional(),
  note: optionalText(2000).optional(),
  /** null takes the pupil off every manager. A manager may only take an unassigned pupil. */
  manager_id: idField().nullable().optional(),
});
export type CrmStudentUpdate = z.infer<typeof CrmStudentUpdate>;

export const CrmStudentListQuery = z.object({
  /** Name, email or note by text; the phone by four or more of its digits. */
  search: queryText(100),
  /** Only the signed-in manager's pupils. */
  mine: queryBool,
  manager_id: queryInt({ ge: 1, le: INT4_MAX }),
  /** Pupils with no manager. */
  unassigned: queryBool,
  page: queryIntDefault(1, { ge: 1, le: INT4_MAX }),
  page_size: queryIntDefault(50, { ge: 1, le: 200 }),
});
export type CrmStudentListQuery = z.infer<typeof CrmStudentListQuery>;

export interface CrmAccess {
  plan: CrmPlan;
  /** null: no end date. */
  expires_at: string | null;
}

export interface CrmStudent {
  id: number;
  full_name: string;
  /** Digits, country code first, no `+`. */
  phone: string | null;
  parent_phone: string | null;
  email: string | null;
  /** The linked platform account, if any. */
  user_id: number | null;
  manager_id: number | null;
  manager_name: string | null;
  source: string | null;
  note: string | null;
  /**
   * False when the viewer is a manager and the pupil is another manager's: the three money
   * fields are then 0 / 0 / null and say nothing.
   */
  money_visible: boolean;
  balance_uzs: number;
  /** Everything ever bought. */
  spent_uzs: number;
  /** The last day money came in, `YYYY-MM-DD`. */
  last_paid_on: string | null;
  /** Live paid access on the linked account, or null. */
  access: CrmAccess | null;
  created_at: string;
}

export interface CrmStudentList {
  items: CrmStudent[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface CrmProgress {
  tests_completed: number;
  best_total_score: number | null;
  last_total_score: number | null;
  last_test_at: string | null;
  homework_done: number;
  lessons_done: number;
}

export interface CrmAccount {
  user_id: number;
  email: string;
  full_name: string | null;
  phone: string | null;
  personal_code: string;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
  subscription: {
    plan: "free" | CrmPlan;
    status: string;
    expires_at: string | null;
    payment_provider: string | null;
  } | null;
  progress: CrmProgress;
}

export interface CrmStudentProfile {
  student: CrmStudent;
  ledger: CrmLedgerRow[];
  trials: CrmTrial[];
  account: CrmAccount | null;
}

export interface CrmStudentCreateResult {
  student: CrmStudent;
  replayed: boolean;
}

/** The 409 `detail` when a phone or an account already belongs to someone. */
export interface CrmConflict {
  code: "PHONE_TAKEN" | "ACCOUNT_LINKED" | "EMAIL_TAKEN" | "ACCOUNT_PHONE_TAKEN";
  message: string;
  existing_student_id?: number;
  existing_user_id?: number;
}

// ---------------------------------------------------------------------------------------------
// Platform accounts
// ---------------------------------------------------------------------------------------------

export const CrmAccountSearchQuery = z.object({ search: z.string().trim().min(2).max(100) });
export type CrmAccountSearchQuery = z.infer<typeof CrmAccountSearchQuery>;

export interface CrmAccountHit {
  user_id: number;
  email: string;
  full_name: string | null;
  phone: string | null;
  /** The CRM pupil this account is already linked to, if any. */
  linked_student_id: number | null;
}

export const CrmAccountLink = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("link"), user_id: idField() }),
  z.object({
    mode: z.literal("create"),
    email: z
      .string()
      .trim()
      .max(255)
      .pipe(z.email("Email noto'g'ri"))
      .transform((v) => v.toLowerCase()),
  }),
]);
export type CrmAccountLink = z.infer<typeof CrmAccountLink>;

export interface CrmAccountLinkResult {
  account: CrmAccount;
  /** A new account's login, shown this once. */
  credentials: { email: string; temporary_password: string } | null;
}

// ---------------------------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------------------------

export const CrmTopupCreate = z.object({
  request_id: z.uuid(),
  amount_uzs: soms(CRM_AMOUNT_LIMIT),
  method: CrmPayMethod,
  /** A gift onto the balance: it can be spent, but it is not income. */
  bonus: z.boolean().optional().default(false),
  note: optionalText(2000),
});
export type CrmTopupCreate = z.infer<typeof CrmTopupCreate>;

export const CrmPurchaseCreate = z.object({
  request_id: z.uuid(),
  product_id: idField(),
  /**
   * A price other than the list price - a discount. Only the head manager, a cashier or an admin
   * may set one.
   */
  price_uzs: soms(CRM_PRICE_LIMIT).nullish(),
  /**
   * "To'lab sotib olish": the pupil pays now. The shortfall (price minus what the balance
   * already holds) is topped up in this method first, then the purchase is made.
   */
  pay_method: CrmPayMethod.nullish(),
  note: optionalText(2000),
});
export type CrmPurchaseCreate = z.infer<typeof CrmPurchaseCreate>;

export interface CrmLedgerRow {
  id: number;
  student_id: number;
  student_name: string;
  student_phone: string | null;
  kind: CrmLedgerKind;
  amount_uzs: number;
  method: CrmMethod;
  /** False for a bonus top-up and for every purchase. */
  is_income: boolean;
  product_id: number | null;
  product_name: string | null;
  list_price_uzs: number | null;
  manager_id: number | null;
  manager_name: string | null;
  /** What the purchase opened. */
  access_plan: CrmPlan | null;
  access_until: string | null;
  note: string | null;
  /** `YYYY-MM-DD` in Tashkent. */
  paid_on: string;
  created_by_name: string | null;
  created_at: string;
  /** True for a row brought over from the old kassa journal. */
  legacy: boolean;
}

export interface CrmMoneyResult {
  /** The rows written: one top-up, one purchase, or both. */
  entries: CrmLedgerRow[];
  balance_uzs: number;
  /** True when this request id was already saved: nothing new was recorded. */
  replayed: boolean;
  /** What a purchase opened on the linked account. */
  access: CrmAccess | null;
  /** A group product's invite link, to hand to the pupil. */
  telegram_link: string | null;
}

export const CrmLedgerQuery = z.object({
  from: queryDate(),
  to: queryDate(),
  manager_id: queryInt({ ge: 1, le: INT4_MAX }),
  kind: queryOneOf(["topup", "purchase"] as const),
  method: queryOneOf(["cash", "card", "transfer", "payme", "balance"] as const),
  search: queryText(100),
  page: queryIntDefault(1, { ge: 1, le: INT4_MAX }),
  page_size: queryIntDefault(50, { ge: 1, le: 500 }),
});
export type CrmLedgerQuery = z.infer<typeof CrmLedgerQuery>;

export interface CrmLedgerList {
  items: CrmLedgerRow[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

// ---------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------

export const CrmReportQuery = z.object({
  /** Inclusive, `YYYY-MM-DD`. Both default to today in Tashkent. */
  from: queryDate(),
  to: queryDate(),
  manager_id: queryInt({ ge: 1, le: INT4_MAX }),
  /** Also report the window of the same length just before this one. */
  compare: queryBool,
});
export type CrmReportQuery = z.infer<typeof CrmReportQuery>;

export interface CrmMethodSum {
  method: CrmPayMethod;
  income_uzs: number;
  count: number;
}

export interface CrmManagerSum {
  manager_id: number | null;
  manager_name: string | null;
  income_uzs: number;
  income_count: number;
  sales_uzs: number;
  sales_count: number;
}

export interface CrmProductSum {
  product_id: number | null;
  product_name: string;
  sales_uzs: number;
  count: number;
}

export interface CrmDaySum {
  day: string;
  income_uzs: number;
  sales_uzs: number;
}

export interface CrmReportBlock {
  from: string;
  to: string;
  /** Real money in: top-ups that are not bonuses. */
  income_uzs: number;
  income_count: number;
  /** Purchases: what was sold. */
  sales_uzs: number;
  sales_count: number;
  bonus_uzs: number;
  /** Cash vs electronic, every method listed, zeros included. */
  by_method: CrmMethodSum[];
  by_manager: CrmManagerSum[];
  by_product: CrmProductSum[];
  /** Every day of the window, zeros included. */
  by_day: CrmDaySum[];
  /** Income per Tashkent hour 0..23, for a one-day window; empty otherwise. */
  by_hour: number[];
}

export interface CrmReport {
  /** `all` for the head manager, cashier and admin; `mine` for a manager. */
  scope: "all" | "mine";
  today: string;
  current: CrmReportBlock;
  previous: CrmReportBlock | null;
}

export interface CrmDashboard {
  scope: "all" | "mine";
  today: string;
  month_start: string;
  today_block: CrmReportBlock;
  month: CrmReportBlock;
  /** The same days of last month, for the comparison. */
  previous_month: CrmReportBlock;
  students_total: number;
  students_new_month: number;
  students_mine: number;
  trials_planned: number;
  /** Money sitting on balances, unspent. */
  balances_uzs: number;
  recent: CrmLedgerRow[];
}

// ---------------------------------------------------------------------------------------------
// Trial lessons
// ---------------------------------------------------------------------------------------------

const scheduledAt = () =>
  z
    .string()
    .trim()
    .refine((v) => !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v), "Vaqt noto'g'ri");

export const CrmTrialCreate = z.object({
  subject: z.string().trim().min(1, "Fan kiritilmagan").max(60),
  /** ISO date-time; without an offset it is Tashkent time. */
  scheduled_at: scheduledAt(),
  teacher_name: optionalText(120),
  note: optionalText(2000),
});
export type CrmTrialCreate = z.infer<typeof CrmTrialCreate>;

export const CrmTrialUpdate = z.object({
  subject: z.string().trim().min(1).max(60).optional(),
  scheduled_at: scheduledAt().optional(),
  teacher_name: optionalText(120).optional(),
  note: optionalText(2000).optional(),
  status: CrmTrialStatus.optional(),
});
export type CrmTrialUpdate = z.infer<typeof CrmTrialUpdate>;

export const CrmTrialListQuery = z.object({
  status: queryOneOf(CRM_TRIAL_STATUSES),
  from: queryDate(),
  to: queryDate(),
  mine: queryBool,
});
export type CrmTrialListQuery = z.infer<typeof CrmTrialListQuery>;

export interface CrmTrial {
  id: number;
  student_id: number;
  student_name: string;
  student_phone: string | null;
  subject: string;
  scheduled_at: string;
  teacher_name: string | null;
  note: string | null;
  status: CrmTrialStatus;
  manager_id: number | null;
  manager_name: string | null;
  created_at: string;
}

// ---------------------------------------------------------------------------------------------
// Products and prices
// ---------------------------------------------------------------------------------------------

const telegramLink = () =>
  optionalText(500).refine((v) => v === null || /^https:\/\/(t\.me|telegram\.me)\//i.test(v), {
    message: "Telegram havolasi https://t.me/... bilan boshlanadi",
  });

export const CrmProductCreate = z.object({
  name: z.string().trim().min(1, "Nomi kiritilmagan").max(120),
  channel: CrmChannel.default("online"),
  /** The website plan a purchase opens, or null for a product that opens nothing on the site. */
  grants_plan: z.enum(["basic", "premium"]).nullable().default(null),
  months: z.number().int().min(1).max(36).default(1),
  price_uzs: soms(CRM_PRICE_LIMIT),
  teacher_name: optionalText(120),
  telegram_link: telegramLink(),
  description: optionalText(2000),
  is_active: z.boolean().default(true),
  sort_order: z.number().int().min(0).max(10_000).default(0),
});
export type CrmProductCreate = z.infer<typeof CrmProductCreate>;

/** A website plan's row keeps its plan and its one month: only the rest can change. */
export const CrmProductUpdate = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  channel: CrmChannel.optional(),
  grants_plan: z.enum(["basic", "premium"]).nullable().optional(),
  months: z.number().int().min(1).max(36).optional(),
  price_uzs: soms(CRM_PRICE_LIMIT).optional(),
  teacher_name: optionalText(120).optional(),
  telegram_link: telegramLink().optional(),
  description: optionalText(2000).optional(),
  is_active: z.boolean().optional(),
  sort_order: z.number().int().min(0).max(10_000).optional(),
});
export type CrmProductUpdate = z.infer<typeof CrmProductUpdate>;

export interface CrmProduct {
  id: number;
  name: string;
  channel: CrmChannel;
  /** Set on the website's own two plans: this row's price is the site's price. */
  tier: CrmPlan | null;
  grants_plan: CrmPlan | null;
  months: number;
  price_uzs: number;
  teacher_name: string | null;
  telegram_link: string | null;
  description: string | null;
  is_active: boolean;
  sort_order: number;
  updated_at: string;
  updated_by_name: string | null;
}

// ---------------------------------------------------------------------------------------------
// Managers
// ---------------------------------------------------------------------------------------------

export interface CrmManager {
  id: number;
  full_name: string | null;
  email: string;
  role: "manager" | "head_manager";
  is_active: boolean;
  students_count: number;
  /** null: another manager's money, which a manager does not see. */
  today_income_uzs: number | null;
  month_income_uzs: number | null;
  month_sales_uzs: number | null;
}

/** The head manager opens an account for a new manager. */
export const CrmManagerCreate = z.object({
  full_name: z.string().trim().min(1, "Ism kiritilmagan").max(255),
  email: z
    .string()
    .trim()
    .max(255)
    .pipe(z.email("Email noto'g'ri"))
    .transform((v) => v.toLowerCase()),
  phone: phoneField(),
});
export type CrmManagerCreate = z.infer<typeof CrmManagerCreate>;

export interface CrmManagerCreateResult {
  manager: CrmManager;
  /** The login, shown this once. */
  credentials: { email: string; temporary_password: string };
}

/** Switch a manager's account off (they can no longer sign in) or back on. */
export const CrmManagerUpdate = z.object({ is_active: z.boolean() });
export type CrmManagerUpdate = z.infer<typeof CrmManagerUpdate>;

export const CrmAssign = z.object({
  student_ids: z.array(idField()).min(1).max(500),
  /** null takes them off every manager. */
  manager_id: idField().nullable(),
});
export type CrmAssign = z.infer<typeof CrmAssign>;

// ---------------------------------------------------------------------------------------------
// The old kassa journal
// ---------------------------------------------------------------------------------------------

export interface CrmLegacyPreview {
  /** So'm rows not brought over yet. */
  pending_rows: number;
  pending_uzs: number;
  /** Dollar rows: the CRM is so'm only, so they stay in the old journal's CSV. */
  usd_rows: number;
  already_imported: number;
}

export interface CrmLegacyResult {
  imported_rows: number;
  students_created: number;
  students_matched: number;
  skipped_usd: number;
}

/** Public: the website's two plan prices, as the CRM's head manager set them. */
export interface PlanPrices {
  basic: number;
  premium: number;
}

/** One line of a pupil's own history on the website: money paid in, or something it bought. */
export interface CrmMyEntry {
  id: number;
  kind: CrmLedgerKind;
  amount_uzs: number;
  /** How a top-up was paid; `balance` for a purchase. */
  method: CrmMethod;
  /** A top-up the centre gave, not one the pupil paid for. */
  bonus: boolean;
  product_name: string | null;
  /** What a purchase opened on the website, and until when. */
  access_plan: CrmPlan | null;
  access_until: string | null;
  /** `YYYY-MM-DD` in Tashkent. */
  paid_on: string;
}

/**
 * GET /crm/me - the signed-in user's own centre account, read-only. Everyone the CRM has not
 * linked to a pupil, which is almost everyone, gets `linked: false`: never a 404. No note, no
 * manager, nothing the staff wrote for each other.
 */
export type CrmMyAccount =
  | { linked: false }
  | {
      linked: true;
      balance_uzs: number;
      /** The newest first, at most 50. */
      entries: CrmMyEntry[];
      /** How many rows there are in all. */
      entries_total: number;
    };

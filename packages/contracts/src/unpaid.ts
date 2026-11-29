/**
 * Checkouts that were started and not paid — and why.
 *
 * Every "Get Standard / Pro" press makes a `payment_orders` row before the pupil reaches Payme, so
 * the number of orders counts *checkouts started*, not sales; most of them are never paid. This is
 * what the platform knows about the unpaid ones:
 *
 *   - **how far the pupil got**, read off the Payme fields already on the order (`UnpaidStage`);
 *   - **what the pupil says stopped them**, asked once, on their next visit (`UnpaidReason`).
 *
 * The pupil's side is `GET /payments/unpaid/ask` and `POST /payments/unpaid/:order_id/feedback`;
 * the Kassa's is `GET /crm/unpaid`.
 */
import { z } from "zod";

/** What a pupil can say stopped them. `skipped` is the card closed without an answer. */
export const UNPAID_REASONS = [
  "too_expensive",
  "no_card",
  "payment_failed",
  "pay_cash",
  "just_looking",
  "other",
] as const;
export type UnpaidReason = (typeof UNPAID_REASONS)[number];
export type UnpaidAnswer = UnpaidReason | "skipped";

/**
 * How far an unpaid checkout got, from the order's Payme fields:
 *
 *   - `opened`    — Payme was opened, no card was ever submitted (no Payme transaction);
 *   - `card_step` — a card was submitted, the payment was never confirmed (Payme state 1);
 *   - `timed_out` — Payme gave up waiting for the confirmation (state -1, reason 4);
 *   - `failed`    — Payme refused the payment: a debit or processing error (state -1, any other reason);
 *   - `abandoned` — never reached a card, and the order was let go: a newer checkout replaced it,
 *                   or its promo code was given back.
 */
export const UNPAID_STAGES = ["opened", "card_step", "timed_out", "failed", "abandoned"] as const;
export type UnpaidStage = (typeof UNPAID_STAGES)[number];

/** The pupil's labels: English as the rest of the student site, Uzbek beneath. */
export const UNPAID_REASON_PUPIL: Record<UnpaidReason, { en: string; uz: string }> = {
  too_expensive: { en: "Too expensive", uz: "Qimmat" },
  no_card: { en: "No Payme / Uzcard / Humo card", uz: "Karta yo'q" },
  payment_failed: { en: "The payment didn't go through", uz: "To'lov o'tmadi" },
  pay_cash: { en: "I'll pay in cash at the centre", uz: "Markazda naqd to'layman" },
  just_looking: { en: "Just looking", uz: "Shunchaki ko'rdim" },
  other: { en: "Other", uz: "Boshqa" },
};

/** The staff's labels, in the Kassa's two languages and the Telegram card's Uzbek. */
export const UNPAID_REASON_STAFF: Record<UnpaidAnswer | "none", { uz: string; ru: string }> = {
  too_expensive: { uz: "Qimmat", ru: "Дорого" },
  no_card: { uz: "Payme / Uzcard / Humo karta yo'q", ru: "Нет карты Payme / Uzcard / Humo" },
  payment_failed: { uz: "To'lov o'tmadi", ru: "Оплата не прошла" },
  pay_cash: { uz: "Markazda naqd to'lamoqchi", ru: "Хочет оплатить наличными в центре" },
  just_looking: { uz: "Shunchaki ko'rgan", ru: "Просто смотрел" },
  other: { uz: "Boshqa", ru: "Другое" },
  skipped: { uz: "Javob bermadi (yopdi)", ru: "Не ответил (закрыл)" },
  none: { uz: "Hali so'ralmagan", ru: "Ещё не спрошен" },
};

export const UNPAID_STAGE_STAFF: Record<UnpaidStage, { uz: string; ru: string }> = {
  opened: { uz: "Payme ochildi, karta kiritilmadi", ru: "Открыл Payme, карту не ввёл" },
  card_step: { uz: "Karta kiritildi, tasdiqlanmadi", ru: "Ввёл карту, не подтвердил" },
  timed_out: { uz: "Payme kutib, bekor qildi", ru: "Payme отменил по таймауту" },
  failed: { uz: "Payme to'lovni o'tkazmadi", ru: "Payme не провёл оплату" },
  abandoned: { uz: "Tashlab ketildi", ru: "Брошен" },
};

/** The note a pupil can add, mostly to "Other". */
export const UNPAID_NOTE_MAX = 500;

export const UnpaidFeedbackRequest = z.object({
  reason: z.enum([...UNPAID_REASONS, "skipped"]),
  note: z
    .string()
    .max(UNPAID_NOTE_MAX)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : undefined)),
});
export type UnpaidFeedbackRequest = z.infer<typeof UnpaidFeedbackRequest>;

/** `GET /payments/unpaid/ask`: the one checkout to ask the signed-in pupil about, or none. */
export interface UnpaidAsk {
  order: {
    order_id: number;
    plan: "basic" | "premium";
    amount_som: number;
    created_at: string;
    stage: UnpaidStage;
  } | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (v: string) => DAY.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

function dayParam() {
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

/** Inclusive Tashkent days. `to` defaults to today, `from` to six days before `to`. */
export const CrmUnpaidQuery = z.object({ from: dayParam(), to: dayParam() });
export type CrmUnpaidQuery = z.infer<typeof CrmUnpaidQuery>;

/** The longest window one request reads, in days. */
export const CRM_UNPAID_MAX_DAYS = 366;

/** One pupil who started a checkout in the window and has not paid since. */
export interface CrmUnpaidRow {
  user_id: number;
  /** Their Kassa card, when they have one. */
  crm_student_id: number | null;
  full_name: string;
  email: string;
  phone: string | null;
  manager_name: string | null;
  /** The last checkout in the window. */
  plan: "basic" | "premium";
  amount_som: number;
  discount_som: number;
  promo_code: string | null;
  stage: UnpaidStage;
  last_try_at: string;
  /** Checkouts started in the window. */
  tries: number;
  /** The pupil's latest answer about any of those checkouts; null when not asked yet. */
  reason: UnpaidAnswer | null;
  note: string | null;
  answered_at: string | null;
  /** Access they hold today some other way (cash at the centre, a trial…), so nobody calls in vain. */
  current_plan: "basic" | "premium" | null;
  current_plan_until: string | null;
  current_plan_source: string | null;
}

export interface CrmUnpaidReport {
  from: string;
  to: string;
  /** Pupils who started at least one checkout in the window. */
  started: number;
  /** …of whom paid one, then or since. */
  paid: number;
  /** …of whom have not: `rows.length`. */
  didnt_pay: number;
  /** Checkouts (orders) started in the window, and how many of those were paid. */
  checkouts: number;
  paid_checkouts: number;
  by_reason: Record<UnpaidAnswer | "none", number>;
  by_stage: Record<UnpaidStage, number>;
  rows: CrmUnpaidRow[];
}

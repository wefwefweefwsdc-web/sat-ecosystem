/** Website enquiry and book-order fields. Bounded before persistence and bot delivery. */
import { z } from "zod";

/**
 * The printed books the landing page sells. The id is the stable handle a stored order keeps,
 * so it is never renumbered; web/src/app/data/books.ts carries the same seven with their covers
 * and copy, and the two are kept in step by hand.
 */
export const BOOK_IDS = ["math_1", "math_2", "math_3", "math_4", "english_1", "english_2", "english_3"] as const;
export type BookCatalogId = (typeof BOOK_IDS)[number];

export interface BookCatalogEntry {
  label: string;
  title: string;
  /** The shelf price in so'm. The Kassa still records the real sale amount. */
  price_uzs: number;
}

export const BOOK_CATALOG: Record<BookCatalogId, BookCatalogEntry> = {
  math_1: { label: "Math 1", title: "Foundation Digital SAT Math — Part 1", price_uzs: 50_000 },
  math_2: { label: "Math 2", title: "Foundation Digital SAT Math — Part 2", price_uzs: 50_000 },
  math_3: { label: "Math 3", title: "Foundation Digital SAT Math — Part 3", price_uzs: 50_000 },
  math_4: { label: "Math 4", title: "Foundation Digital SAT Math — Part 4", price_uzs: 50_000 },
  english_1: { label: "English 1", title: "Foundation Digital SAT English — Part 1", price_uzs: 50_000 },
  english_2: { label: "English 2", title: "Foundation Digital SAT English — Part 2", price_uzs: 50_000 },
  english_3: { label: "English 3", title: "Foundation Digital SAT English — Part 3", price_uzs: 50_000 },
};

/** Copies of one title a single order may ask for. */
export const BOOK_ORDER_MAX_QTY = 20;

/** One cart line as the landing page sends it. */
export const BookOrderItem = z.object({
  book_id: z.enum(BOOK_IDS),
  qty: z.number().int().min(1).max(BOOK_ORDER_MAX_QTY),
});
export type BookOrderItem = z.infer<typeof BookOrderItem>;

/**
 * One line of a stored book order: the API writes these into `website_orders.payload.items`
 * with the catalogue's label, title and price at the moment of ordering, plus `total_uzs`.
 */
export interface BookOrderLine {
  book_id: BookCatalogId;
  label: string;
  title: string;
  qty: number;
  price_uzs: number;
}

export const BookOrderRequest = z.object({
  phone: z.string().trim().min(5).max(40),
  // Hero inquiry form fields.
  full_name: z.string().max(4000).nullable().default(null),
  role: z.string().max(4000).nullable().default(null),
  need: z.string().max(4000).nullable().default(null),
  notes: z.string().max(4000).nullable().default(null),
  // Legacy book-modal fields, kept for backward compat.
  first_name: z.string().max(4000).nullable().default(null),
  last_name: z.string().max(4000).nullable().default(null),
  address: z.string().max(4000).nullable().default(null),
  book_title: z.string().max(4000).nullable().default(null),
  // The cart (web, Nov 2026): several titles with a count each. When present the API rewrites
  // `book_title` from it, so a reader that only knows `book_title` still sees every book.
  items: z
    .array(BookOrderItem)
    .min(1)
    .max(BOOK_IDS.length)
    .refine((items) => new Set(items.map((i) => i.book_id)).size === items.length, "Each book appears once")
    .nullish(),
  // The ad landing page (/kurs). Absent from the other forms' payloads, so left out, not nulled.
  age: z.string().trim().max(60).nullish(),
  city: z.string().trim().max(80).nullish(),
  source: z.string().trim().max(60).nullish(),
  utm_source: z.string().trim().max(200).nullish(),
  utm_medium: z.string().trim().max(200).nullish(),
  utm_campaign: z.string().trim().max(200).nullish(),
  utm_content: z.string().trim().max(200).nullish(),
  utm_term: z.string().trim().max(200).nullish(),
});
export type BookOrderRequest = z.infer<typeof BookOrderRequest>;

/**
 * The 200 body of `POST /orders/book`. The handler returns it on every path — Telegram
 * unconfigured, no recipients, every send failing — so `ok` is never anything but `true`.
 */
export interface BookOrderResult {
  ok: boolean;
}

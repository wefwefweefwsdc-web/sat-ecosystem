/**
 * The staff bot: TELEGRAM_BOT_TOKEN posting into the staff group(s) in TELEGRAM_ORDER_CHAT_ID.
 *
 * It posts one card per website order and one per error report, and the buttons on those cards
 * work in place: a press is answered at once with a toast, and the card it was pressed on is
 * edited to show the new status and who set it — no new message per press. Reports arrive as
 * ONE photo message (screenshot + card + buttons) instead of a text and a separate photo.
 *
 * Who may press: anyone (not a bot) in an allowed staff chat. When TELEGRAM_REPORT_ADMIN_IDS
 * is set it narrows that to those Telegram user ids. A press from anywhere else gets a toast,
 * never a silent spinner.
 *
 * Environment is read at call time, nothing is sent at module load, and config.ts is not
 * imported here, so the isolated route checks can load this file with a bare environment.
 */
import { sql } from "drizzle-orm";
import { db } from "../../db/client";
import { telegramWebhookSecret } from "../../lib/telegramSecurity";
import {
  BOOK_CATALOG,
  REPORT_REPLY_MAX,
  UNPAID_REASON_STAFF,
  UNPAID_STAGE_STAFF,
  type BookCatalogId,
  type BookOrderLine,
  type UnpaidReason,
  type UnpaidStage,
} from "@sat/contracts";
import { replyToReport } from "./replies";

type TgResult = { ok: boolean; result?: any; description?: string };
type Button = { text: string; callback_data: string } | { text: string; url: string };
type Keyboard = { inline_keyboard: Button[][] };

const CAPTION_MAX = 1024;
const TEXT_MAX = 4096;
const PAGE = 8;

const token = () => process.env.TELEGRAM_BOT_TOKEN ?? "";
const list = (value: string | undefined) =>
  (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const staffChats = () => list(process.env.TELEGRAM_ORDER_CHAT_ID);

/** Telegram refuses a whole message over one bad URL button, so only an https origin is used. */
function siteUrl(): string {
  const configured = (process.env.FRONTEND_URL ?? "").split(",")[0]!.trim().replace(/\/+$/, "");
  return /^https:\/\/[^\s/]+/.test(configured) ? configured : "https://satecosystem.uz";
}

async function call(method: string, payload: Record<string, unknown> | FormData, timeoutMs = 10_000): Promise<TgResult> {
  const t = token();
  if (!t) return { ok: false, description: "no bot token" };
  try {
    const form = payload instanceof FormData;
    const res = await fetch(`https://api.telegram.org/bot${t}/${method}`, {
      method: "POST",
      ...(form ? {} : { headers: { "content-type": "application/json" } }),
      body: form ? payload : JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await res.json().catch(() => null)) as TgResult | null;
    return body && typeof body === "object" ? body : { ok: false };
  } catch {
    // The token is in the URL, so the error itself is never printed.
    return { ok: false, description: "request failed" };
  }
}

// ---------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------

const esc = (value: unknown) =>
  String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Clip by code points before escaping, so an entity or a surrogate pair is never cut. */
function clip(value: unknown, max: number): string {
  const chars = [...String(value ?? "")];
  return chars.length > max ? chars.slice(0, Math.max(0, max - 1)).join("") + "…" : chars.join("");
}

const oneLine = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();

const nowLabel = () =>
  new Date().toLocaleString("en-GB", { timeZone: "Asia/Tashkent", hour: "2-digit", minute: "2-digit" });

/** "Aziz · 14:05" — the presser's Telegram name, never their id or username. */
function whoLine(from: any): string {
  const name = oneLine(`${from?.first_name ?? ""} ${from?.last_name ?? ""}`) || "staff";
  return `${clip(name, 40)} · ${nowLabel()}`;
}

/** "by Aziz · 14:05". */
const byLine = (from: any) => `by ${whoLine(from)}`;

const roleLabel = (role: unknown) => String(role ?? "").toLowerCase().replace(/_/g, " ");

// ---------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------

const REPORT_STATUS = {
  open: { icon: "🆕", label: "Open", done: "Reopened" },
  in_process: { icon: "🛠", label: "In process", done: "In process" },
  resolved: { icon: "✅", label: "Solved", done: "Solved" },
  rejected: { icon: "🚫", label: "Rejected", done: "Rejected" },
} as const;
type ReportStatus = keyof typeof REPORT_STATUS;
const isReportStatus = (s: string): s is ReportStatus => s in REPORT_STATUS;
const reportStatus = (s: unknown) => REPORT_STATUS[isReportStatus(String(s)) ? (String(s) as ReportStatus) : "open"];

interface ReportRow {
  id: number;
  subject: string;
  message: string;
  status: string;
  page_path?: string | null;
  at?: string | null;
  reporter?: string | null;
  reporter_role?: string | null;
  user_id?: number | null;
  has_screenshot?: boolean;
  /** Staff answers already sent to the reporter. */
  replies?: number;
}

/** Everything a card shows, in one row. `at` is formatted by Postgres in Tashkent time. */
const REPORT_COLUMNS = sql`r.id, r.subject, r.message, r.status, r.page_path, r.user_id,
  to_char(r.created_at AT TIME ZONE 'Asia/Tashkent', 'FMDD Mon, HH24:MI') AS at,
  (r.screenshot IS NOT NULL) AS has_screenshot,
  u.full_name AS reporter, u.role AS reporter_role,
  (SELECT count(*)::int FROM notifications n
    WHERE n.user_id = r.user_id AND n.related_type = 'report' AND n.related_id = r.id
      AND n.notification_type = 'report_reply') AS replies`;

async function loadReport(id: number): Promise<ReportRow | undefined> {
  const [row] = await db.execute(
    sql`SELECT ${REPORT_COLUMNS} FROM user_reports r LEFT JOIN users u ON u.id = r.user_id WHERE r.id = ${id}`,
  );
  return row as ReportRow | undefined;
}

/**
 * A page where the pupil was answering questions: exam, trial exam, homework, math-vocab quiz.
 * A copy of `QUESTION_PAGE` in `web/src/app/core/support/bug-report.ts`; change both together.
 * A report from one is flagged so nobody in the group answers the question for the pupil.
 */
const SITTING_PAGE =
  /^\/(exam\/[^/]+|trial\/exam|courses\/[^/]+\/topics\/[^/]+\/homework|math-vocab\/units\/[^/]+\/quiz)\/?$/;
export const sentDuringSitting = (path: string | null | undefined): boolean => !!path && SITTING_PAGE.test(path);
export const SITTING_WARNING = "⚠️ <b>Sent during a test or homework.</b> Fix bugs only — don't answer the question.";

/** The card. Returns null when it cannot fit in `max` even with the message left out. */
function reportCard(r: ReportRow, max: number, note?: string): string | null {
  const st = reportStatus(r.status);
  const who = r.reporter
    ? `${clip(oneLine(r.reporter), 60)}${r.reporter_role ? ` · ${roleLabel(r.reporter_role)}` : ""}`
    : r.user_id
      ? `User #${r.user_id}`
      : "";
  const head = [
    `${st.icon} <b>Report #${r.id}</b> · ${st.label}`,
    sentDuringSitting(r.page_path) && SITTING_WARNING,
    `<b>${esc(clip(oneLine(r.subject), 150))}</b>`,
    who && `👤 ${esc(who)}`,
    r.page_path && `📄 ${esc(clip(r.page_path, 120))}`,
    r.at && `🕒 ${esc(r.at)}`,
    Number(r.replies) > 0 && `💬 ${Number(r.replies) === 1 ? "1 answer" : `${Number(r.replies)} answers`} sent to the pupil`,
  ].filter(Boolean).join("\n");
  const tail = note ? `\n\n<i>${esc(note)}</i>` : "";
  for (const n of [3000, 1500, 700, 350, 120, 0]) {
    const body = n && r.message ? `\n\n${esc(clip(String(r.message).trim(), n))}` : "";
    const out = head + body + tail;
    if (out.length <= max) return out;
  }
  return null;
}

interface ListPlace { f: "u" | "a"; off: number }

function reportKeyboard(r: ReportRow, opts: { textMode: boolean; from?: ListPlace }): Keyboard {
  const back = opts.from ? `:${opts.from.f}:${opts.from.off}` : "";
  const button = (s: ReportStatus, text: string): Button => ({
    text: r.status === s ? `• ${text}` : text,
    callback_data: `rs:${r.id}:${s}${back}`,
  });
  const rows: Button[][] = [[button("in_process", "🛠 In process"), button("resolved", "✅ Solved"), button("rejected", "🚫 Reject")]];
  if (r.status !== "open") rows.push([button("open", "↩️ Reopen")]);
  rows.push([{ text: "💬 Answer the pupil", callback_data: `rr:${r.id}` }]);
  const nav: Button[] = [];
  if (opts.textMode && r.has_screenshot) nav.push({ text: "🖼 Screenshot", callback_data: `rp:${r.id}` });
  nav.push(opts.from
    ? { text: "⬅️ Back", callback_data: `rl:${opts.from.f}:${opts.from.off}` }
    : { text: "📋 Reports", callback_data: "rn" });
  nav.push({ text: "📊 Status", callback_data: "st" });
  rows.push(nav);
  rows.push([{ text: "Open in admin", url: `${siteUrl()}/admin/reports` }]);
  return { inline_keyboard: rows };
}

function screenshotBlob(dataUrl: string): Blob | null {
  const comma = dataUrl.indexOf(",");
  if (!dataUrl.startsWith("data:image/png;base64,") || comma < 0) return null;
  const bytes = Buffer.from(dataUrl.slice(comma + 1), "base64");
  return bytes.length ? new Blob([bytes], { type: "image/png" }) : null;
}

/** sendPhoto first; Telegram refuses some shapes as photos (very tall pages), so then a file. */
async function sendScreenshot(chatId: string, blob: Blob, extra: Record<string, string>): Promise<TgResult> {
  for (const [method, field] of [["sendPhoto", "photo"], ["sendDocument", "document"]] as const) {
    const form = new FormData();
    form.set("chat_id", chatId);
    for (const [k, v] of Object.entries(extra)) form.set(k, v);
    form.set(field, blob, "report.png");
    const sent = await call(method, form, 25_000);
    if (sent.ok) return sent;
  }
  return { ok: false };
}

export interface ReportNotice {
  id: number;
  subject: string;
  message: string;
  path?: string | null;
  screenshot?: string | null;
  reporter?: string | null;
  role?: string | null;
}

/**
 * Posts a new report to every staff chat. Callers run it in the background: the pupil's
 * request has already been answered, so a slow upload never holds the website up.
 */
export async function notifyReport(report: ReportNotice): Promise<void> {
  const chats = staffChats();
  if (!token() || !chats.length) return;
  const row: ReportRow = {
    id: report.id,
    subject: report.subject,
    message: report.message,
    status: "open",
    page_path: report.path ?? null,
    at: new Date().toLocaleString("en-GB", { timeZone: "Asia/Tashkent", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
    reporter: report.reporter ?? null,
    reporter_role: report.role ?? null,
    has_screenshot: !!report.screenshot,
  };
  const blob = report.screenshot ? screenshotBlob(report.screenshot) : null;
  const caption = blob ? reportCard(row, CAPTION_MAX) : null;
  await Promise.all(chats.map(async (chat_id) => {
    if (blob && caption) {
      const sent = await sendScreenshot(chat_id, blob, {
        caption,
        parse_mode: "HTML",
        reply_markup: JSON.stringify(reportKeyboard(row, { textMode: false })),
      });
      if (sent.ok) return;
    }
    // No screenshot, a card too long for a caption, or the upload failed: a text card, whose
    // Screenshot button fetches the picture on demand.
    await call("sendMessage", {
      chat_id,
      text: reportCard(row, TEXT_MAX),
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: reportKeyboard(row, { textMode: true }),
    });
  }));
}

async function reportList(f: "u" | "a", offset: number): Promise<{ text: string; reply_markup: Keyboard }> {
  const where = f === "u" ? sql`WHERE r.status IN ('open', 'in_process')` : sql``;
  const rows = (await db.execute(
    sql`SELECT r.id, r.subject, r.status, r.page_path,
          to_char(r.created_at AT TIME ZONE 'Asia/Tashkent', 'FMDD Mon, HH24:MI') AS at
        FROM user_reports r ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT ${PAGE + 1} OFFSET ${offset}`,
  )) as unknown as { id: number; subject: string; status: string; page_path: string | null; at: string }[];
  const counts = await db.execute(sql`SELECT status, count(*)::int AS count FROM user_reports GROUP BY status`);
  const count = (s: string) => Number(counts.find((c) => c.status === s)?.count ?? 0);
  const page = rows.slice(0, PAGE);
  const title = f === "u" ? "Unresolved reports" : "All reports";
  const summary = (Object.keys(REPORT_STATUS) as ReportStatus[])
    .map((s) => `${REPORT_STATUS[s].icon} ${count(s)}`).join("  ");
  const lines = page.map((r) => `${reportStatus(r.status).icon} <b>#${r.id}</b>${sentDuringSitting(r.page_path) ? " ⚠️" : ""} ${esc(clip(oneLine(r.subject), 60))} · ${esc(r.at)}`);
  const empty = f === "u" ? "Nothing unresolved. 🎉" : "No reports yet.";
  const key = page.some((r) => sentDuringSitting(r.page_path)) ? "\n\n⚠️ sent during a test or homework" : "";
  const text = `📋 <b>${title}</b>${offset ? ` · from ${offset + 1}` : ""}\n${summary}\n\n${lines.join("\n") || empty}${key}`;

  const keyboard: Button[][] = page.map((r) => [{
    text: `${reportStatus(r.status).icon} #${r.id} ${clip(oneLine(r.subject), 28)}`,
    callback_data: `rc:${r.id}:${f}:${offset}`,
  }]);
  const pager: Button[] = [];
  if (offset > 0) pager.push({ text: "⬅️ Newer", callback_data: `rl:${f}:${Math.max(0, offset - PAGE)}` });
  if (rows.length > PAGE) pager.push({ text: "Older ➡️", callback_data: `rl:${f}:${offset + PAGE}` });
  if (pager.length) keyboard.push(pager);
  keyboard.push([
    f === "u" ? { text: "Show all", callback_data: "rl:a:0" } : { text: "Unresolved only", callback_data: "rl:u:0" },
    { text: "🔄 Refresh", callback_data: `rl:${f}:${offset}` },
    { text: "📊 Status", callback_data: "st" },
  ]);
  return { text, reply_markup: { inline_keyboard: keyboard } };
}

// ---------------------------------------------------------------------------------------------
// Website orders
// ---------------------------------------------------------------------------------------------

// Uzbek, like the rest of the card and the Kassa page: the order group is the sales staff.
const ORDER_STATUS = {
  new: { icon: "🆕", label: "Yangi" },
  in_process: { icon: "🛠", label: "Ishda" },
  accepted: { icon: "✅", label: "Tasdiqlandi" },
  rejected: { icon: "🚫", label: "Rad etildi" },
  sold: { icon: "💰", label: "Sotildi" },
} as const;
type OrderStatus = keyof typeof ORDER_STATUS;
const orderStatus = (s: unknown) => ORDER_STATUS[(String(s) in ORDER_STATUS ? String(s) : "new") as OrderStatus];
const SETTABLE_ORDER = ["in_process", "accepted", "rejected"] as const;

interface OrderRow {
  id: number;
  payload: Record<string, unknown> | string;
  status: string;
  at?: string | null;
  manager_name?: string | null;
  manager_id?: number | null;
  purchase_request_id?: string | null;
}

function orderFields(raw: OrderRow["payload"]): Record<string, string> {
  let p: Record<string, unknown> = {};
  try { p = typeof raw === "string" ? JSON.parse(raw) : raw ?? {}; } catch { /* shown as dashes */ }
  const get = (k: string) => (typeof p[k] === "string" && (p[k] as string).trim() ? (p[k] as string) : "");
  return Object.fromEntries(
    [
      "full_name", "first_name", "last_name", "phone", "role", "need", "notes", "book_title", "address",
      "age", "city", "source", "utm_source", "utm_campaign", "utm_content",
    ].map((k) => [k, get(k)]),
  );
}

/**
 * The cart lines of a stored order, or none for a single-book or enquiry payload. The API wrote
 * them from the catalogue; they are re-checked here because the payload column is free JSON.
 */
function orderItems(raw: OrderRow["payload"]): BookOrderLine[] {
  let p: Record<string, unknown> = {};
  try { p = typeof raw === "string" ? JSON.parse(raw) : raw ?? {}; } catch { return []; }
  if (!Array.isArray(p.items)) return [];
  return p.items.flatMap((it: any) => {
    const book = typeof it?.book_id === "string" && it.book_id in BOOK_CATALOG ? BOOK_CATALOG[it.book_id as BookCatalogId] : null;
    const qty = Number(it?.qty);
    if (!book || !Number.isInteger(qty) || qty < 1 || qty > 999) return [];
    const price = Number.isFinite(Number(it?.price_uzs)) && Number(it.price_uzs) >= 0 ? Number(it.price_uzs) : book.price_uzs;
    return [{ book_id: it.book_id as BookCatalogId, label: book.label, title: book.title, qty, price_uzs: price }];
  });
}

/** Where an ad lead came from, in one line: the campaign and the ad, when the link carried them. */
function leadOrigin(p: Record<string, string>): string {
  return [p.utm_source, p.utm_campaign, p.utm_content].filter(Boolean).join(" / ") || p.source || "";
}

/** The same Uzbek fields the group has always read, with the order number and status on top. */
export function orderCard(o: OrderRow, note?: string): string {
  const p = orderFields(o.payload);
  const st = orderStatus(o.status);
  const field = (label: string, value: string) => `${label}: ${esc(clip(value || "—", 600))}`;
  const status = `${st.icon} ${st.label}${o.manager_name ? ` · ${esc(clip(oneLine(o.manager_name), 40))}` : ""}`;
  const lines = p.source
    ? [
        `📣 <b>YANGI LID (Reklama)</b> · #${o.id}`,
        status,
        "",
        field("Ism", p.full_name ?? ""),
        field("Telefon", p.phone ?? ""),
        field("Yosh", p.age ?? ""),
        field("Shahar", p.city ?? ""),
        field("Manba", leadOrigin(p)),
      ]
    : p.full_name
    ? [
        `📋 <b>YANGI SO'ROV (Sayt Hero)</b> · #${o.id}`,
        status,
        "",
        field("Ism", p.full_name),
        field("Telefon", p.phone ?? ""),
        field("Kim", p.role ?? ""),
        field("Nima kerak", p.need ?? ""),
        field("Izoh", p.notes ?? ""),
        field("Kitob", p.book_title ?? ""),
        field("Manzil", p.address ?? ""),
      ]
    : bookLines(o.id, status, p, orderItems(o.payload), field);
  if (o.at) lines.push(`🕒 ${esc(o.at)}`);
  if (note) lines.push("", `<i>${esc(note)}</i>`);
  return lines.join("\n").slice(0, TEXT_MAX);
}

/**
 * A book order: who and where first, then every title with its count and line sum, and the
 * total, so the group can quote the price without opening anything. An order saved before the
 * cart has only `book_title`, shown as it always was.
 */
function bookLines(
  id: number,
  status: string,
  p: Record<string, string>,
  items: BookOrderLine[],
  field: (label: string, value: string) => string,
): string[] {
  const head = [
    `📚 <b>YANGI KITOB BUYURTMASI</b> · #${id}`,
    status,
    "",
    field("Ism", `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim()),
    field("Telefon", p.phone ?? ""),
    field("Manzil", p.address ?? ""),
  ];
  if (!items.length) return [...head.slice(0, 3), field("Kitob", p.book_title ?? ""), ...head.slice(3)];
  const copies = items.reduce((n, l) => n + l.qty, 0);
  const total = items.reduce((n, l) => n + l.qty * l.price_uzs, 0);
  return [
    ...head,
    "",
    `📦 <b>Kitoblar</b> (${copies} dona):`,
    // The short label is how the staff name the books; the full title only made each line wrap.
    ...items.map((l) => `• <b>${esc(l.label)}</b> × ${l.qty} = ${som(l.qty * l.price_uzs)} so'm`),
    `💰 <b>Jami: ${som(total)} so'm</b>`,
    ...(p.notes ? ["", field("Izoh", p.notes)] : []),
  ];
}

function orderKeyboard(o: OrderRow): Keyboard {
  const kassa: Button = { text: "🗂 Kassada ochish", url: `${siteUrl()}/kassa/orders` };
  // Once a sale exists, or a manager has taken the order in the Kassa, the Kassa owns it.
  if (o.status === "sold" || o.purchase_request_id || o.manager_id) return { inline_keyboard: [[kassa]] };
  const label: Record<(typeof SETTABLE_ORDER)[number], string> = {
    in_process: "🛠 Ishga olish",
    accepted: "✅ Tasdiqlash",
    rejected: "🚫 Rad etish",
  };
  return {
    inline_keyboard: [
      SETTABLE_ORDER.map((s) => ({ text: o.status === s ? `• ${label[s]}` : label[s], callback_data: `os:${o.id}:${s}` })),
      [kassa],
    ],
  };
}

/** Posts a new website order to every staff chat. Run in the background by the caller. */
export async function notifyOrder(id: number, payload: Record<string, unknown>): Promise<void> {
  const chats = staffChats();
  if (!token() || !chats.length) return;
  const row: OrderRow = {
    id,
    payload,
    status: "new",
    at: new Date().toLocaleString("en-GB", { timeZone: "Asia/Tashkent", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
  };
  await Promise.all(chats.map(async (chat_id) => {
    const sent = await call("sendMessage", {
      chat_id,
      text: orderCard(row),
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: orderKeyboard(row),
    });
    if (!sent.ok) console.warn("[ORDER] Telegram delivery failed; the order is saved in the Kassa inbox");
  }));
}

/** A pupil said why a checkout was not paid. Everything here is the pupil's own data or text. */
export interface UnpaidNotice {
  full_name: string | null;
  email: string;
  phone: string | null;
  plan: string;
  amount_som: number;
  promo_code: string | null;
  stage: UnpaidStage;
  tries: number;
  reason: UnpaidReason;
  note: string | null;
}

const PLAN_NAME: Record<string, string> = { BASIC: "Standard", PREMIUM: "Pro" };
const som = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");

export async function notifyUnpaidReason(n: UnpaidNotice): Promise<void> {
  const chats = staffChats();
  if (!token() || !chats.length) return;
  const plan = PLAN_NAME[n.plan] ?? n.plan;
  const lines = [
    `🤔 <b>TO'LAMADI — sababi</b>`,
    "",
    `Ism: ${esc(clip(oneLine(n.full_name) || "—", 120))}`,
    `Telefon: ${esc(clip(oneLine(n.phone) || "—", 40))}`,
    `Email: ${esc(clip(oneLine(n.email), 120))}`,
    `Reja: ${esc(plan)} · ${som(n.amount_som)} so'm${n.promo_code ? ` (promo: ${esc(clip(oneLine(n.promo_code), 40))})` : ""}`,
    `Bosqich: ${esc(UNPAID_STAGE_STAFF[n.stage].uz)}`,
    `Urinishlar (14 kun): ${n.tries}`,
    `Sabab: <b>${esc(UNPAID_REASON_STAFF[n.reason].uz)}</b>`,
  ];
  if (n.note) lines.push(`Izoh: «${esc(clip(oneLine(n.note), 600))}»`);
  const text = lines.join("\n").slice(0, TEXT_MAX);
  await Promise.all(chats.map(async (chat_id) => {
    const sent = await call("sendMessage", {
      chat_id,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: [[{ text: "🗂 Kassada ochish", url: `${siteUrl()}/kassa/unpaid` }]] },
    });
    if (!sent.ok) console.warn("[UNPAID] Telegram delivery failed; the answer is in Kassa → To'lamaganlar");
  }));
}

const ORDER_COLUMNS = sql`o.id, o.payload, o.status, o.manager_id, o.purchase_request_id,
  to_char(o.created_at AT TIME ZONE 'Asia/Tashkent', 'FMDD Mon, HH24:MI') AS at`;

// ---------------------------------------------------------------------------------------------
// Status snapshot
// ---------------------------------------------------------------------------------------------

async function statusMessage(): Promise<{ text: string; reply_markup: Keyboard }> {
  let text: string;
  try {
    // Loaded on demand: the snapshot module reads config.ts, which a bare environment lacks.
    const { operationalSnapshot, snapshotMessage } = await import("../operations/service");
    text = esc(snapshotMessage(await operationalSnapshot()).slice(0, 3800));
  } catch {
    text = "Activity snapshot unavailable right now. Try again in a minute.";
  }
  return {
    text: `📊 ${text}\n\n<i>Updated ${nowLabel()}</i>`,
    reply_markup: {
      inline_keyboard: [[
        { text: "🔄 Refresh", callback_data: "st:r" },
        { text: "📋 Reports", callback_data: "rn" },
      ]],
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Updates
// ---------------------------------------------------------------------------------------------

/** An allowed staff chat, a human sender, and — when the allowlist is set — a listed one. */
function allowed(chatId: unknown, from: any): boolean {
  const chat = String(chatId ?? "");
  if (!chat || !staffChats().includes(chat)) return false;
  if (!from || from.is_bot === true || from.id === undefined) return false;
  const operators = list(process.env.TELEGRAM_REPORT_ADMIN_IDS);
  return !operators.length || operators.includes(String(from.id));
}

const NOT_MODIFIED = /message is not modified/i;

/** Edit the pressed message in place; if Telegram will not, post the content as a new one. */
async function editOrSend(
  message: any,
  content: { text: string; reply_markup: Keyboard; caption?: string },
): Promise<void> {
  const chat_id = message?.chat?.id;
  const message_id = message?.message_id;
  const photo = Array.isArray(message?.photo) || typeof message?.caption === "string";
  if (chat_id !== undefined && message_id !== undefined) {
    const edited = photo && content.caption !== undefined
      ? await call("editMessageCaption", { chat_id, message_id, caption: content.caption, parse_mode: "HTML", reply_markup: content.reply_markup })
      : !photo
        ? await call("editMessageText", { chat_id, message_id, text: content.text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: content.reply_markup })
        : { ok: false };
    if (edited.ok || NOT_MODIFIED.test(edited.description ?? "")) return;
  }
  if (chat_id === undefined) return;
  await call("sendMessage", { chat_id, text: content.text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: content.reply_markup });
}

async function sendNew(chat_id: unknown, content: { text: string; reply_markup: Keyboard }) {
  await call("sendMessage", { chat_id, text: content.text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: content.reply_markup });
}

function reportContent(r: ReportRow, from: ListPlace | undefined, note?: string) {
  return {
    text: reportCard(r, TEXT_MAX, note) ?? `Report #${r.id}`,
    caption: reportCard(r, CAPTION_MAX, note) ?? undefined,
    reply_markup: reportKeyboard(r, { textMode: true, from }),
    captionMarkup: reportKeyboard(r, { textMode: false, from }),
  };
}

async function showReport(message: any, r: ReportRow, from: ListPlace | undefined, note?: string) {
  const c = reportContent(r, from, note);
  const photo = Array.isArray(message?.photo) || typeof message?.caption === "string";
  await editOrSend(message, { text: c.text, caption: c.caption, reply_markup: photo ? c.captionMarkup : c.reply_markup });
}

const place = (f?: string, off?: string): ListPlace | undefined =>
  f === "u" || f === "a" ? { f, off: Math.min(100_000, Number(off ?? 0) || 0) } : undefined;

async function handleCallback(cb: any): Promise<void> {
  const message = cb?.message;
  const chatId = message?.chat?.id;
  const data = typeof cb?.data === "string" ? cb.data : "";
  const answer = (text?: string, alert = false) =>
    cb?.id ? call("answerCallbackQuery", { callback_query_id: cb.id, ...(text ? { text, show_alert: alert } : {}) }) : Promise.resolve({ ok: true });

  if (!allowed(chatId, cb?.from)) {
    await answer("These buttons only work for staff in the team group.", true);
    return;
  }

  // Status snapshot: a new message from a card, refreshed in place from its own message.
  if (data === "st" || data === "system_status" || data === "st:r") {
    const content = await statusMessage();
    await Promise.all([
      answer(data === "st:r" ? "Updated" : undefined),
      data === "st:r" ? editOrSend(message, content) : sendNew(chatId, content),
    ]);
    return;
  }

  // Reports list: a new one from a card or a legacy button, paged in place on the list itself.
  let m = /^(?:rn|errors(?::(\d+))?)$/.exec(data);
  if (m) {
    const content = await reportList(m[1] === undefined && data === "rn" ? "u" : "a", Math.min(100_000, Number(m[1] ?? 0)));
    await Promise.all([answer(), sendNew(chatId, content)]);
    return;
  }
  if ((m = /^rl:([ua]):(\d+)$/.exec(data))) {
    const content = await reportList(m[1] as "u" | "a", Math.min(100_000, Number(m[2])));
    await Promise.all([answer(), editOrSend(message, content)]);
    return;
  }

  // One report opened from the list, in place, with a way back.
  if ((m = /^rc:(\d+):([ua]):(\d+)$/.exec(data))) {
    const r = await loadReport(Number(m[1]));
    if (!r) { await answer("That report no longer exists."); return; }
    await Promise.all([answer(), showReport(message, r, place(m[2], m[3]))]);
    return;
  }

  // Status change. `error:` is what the cards posted before this change carry.
  if ((m = /^(?:rs|error):(\d+):(open|in_process|resolved|rejected)(?::([ua]):(\d+))?$/.exec(data))) {
    const id = Number(m[1]);
    const status = m[2] as ReportStatus;
    const [changed] = await db.execute(
      sql`UPDATE user_reports SET status = ${status}, updated_at = now() WHERE id = ${id} RETURNING id`,
    );
    if (!changed) { await answer("That report no longer exists."); return; }
    const r = await loadReport(id);
    const label = REPORT_STATUS[status].done;
    await Promise.all([
      answer(`#${id}: ${label}`),
      r ? showReport(message, r, place(m[3], m[4]), `${REPORT_STATUS[status].icon} ${label} ${byLine(cb.from)}`) : Promise.resolve(),
    ]);
    return;
  }

  // Answer the pupil: a prompt the presser replies to; the reply itself is the answer.
  if ((m = /^rr:(\d+)$/.exec(data))) {
    const r = await loadReport(Number(m[1]));
    if (!r) { await answer("That report no longer exists."); return; }
    await answer("Reply to the message below with your answer.");
    await call("sendMessage", {
      chat_id: chatId,
      text: answerPrompt(r),
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: { force_reply: true, input_field_placeholder: "Your answer for the pupil" },
      ...(message?.message_id !== undefined
        ? { reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true } }
        : {}),
    });
    return;
  }

  // The screenshot of a report shown as a text card, sent as a reply to it.
  if ((m = /^rp:(\d+)$/.exec(data))) {
    const [row] = await db.execute(sql`SELECT screenshot FROM user_reports WHERE id = ${Number(m[1])}`);
    const blob = typeof row?.screenshot === "string" ? screenshotBlob(row.screenshot) : null;
    if (!blob) { await answer("This report has no screenshot."); return; }
    await answer("Sending the screenshot…");
    const extra: Record<string, string> = { caption: `🖼 Report #${m[1]}` };
    if (message?.message_id !== undefined) {
      extra.reply_parameters = JSON.stringify({ message_id: message.message_id, allow_sending_without_reply: true });
    }
    const sent = await sendScreenshot(String(chatId), blob, extra);
    if (!sent.ok) await call("sendMessage", { chat_id: chatId, text: `Could not send the screenshot of report #${m[1]}. It is in the admin panel.` });
    return;
  }

  // Website order status, while the order is still the group's to move.
  if ((m = /^os:(\d+):(in_process|accepted|rejected)$/.exec(data))) {
    const id = Number(m[1]);
    const status = m[2] as OrderStatus;
    const [updated] = await db.execute(
      sql`UPDATE website_orders o SET status = ${status}, updated_at = now()
          WHERE o.id = ${id} AND o.status <> 'sold' AND o.purchase_request_id IS NULL AND o.manager_id IS NULL
          RETURNING ${ORDER_COLUMNS}`,
    );
    if (updated) {
      const o = updated as unknown as OrderRow;
      await Promise.all([
        answer(`#${id}: ${ORDER_STATUS[status].label}`),
        editOrSend(message, { text: orderCard(o, `${ORDER_STATUS[status].icon} ${ORDER_STATUS[status].label} · ${whoLine(cb.from)}`), reply_markup: orderKeyboard(o) }),
      ]);
      return;
    }
    const [current] = await db.execute(
      sql`SELECT ${ORDER_COLUMNS}, u.full_name AS manager_name FROM website_orders o LEFT JOIN users u ON u.id = o.manager_id WHERE o.id = ${id}`,
    );
    if (!current) { await answer("Bu buyurtma endi mavjud emas."); return; }
    const o = current as unknown as OrderRow;
    const why = o.status === "sold" || o.purchase_request_id
      ? "Bu buyurtma uchun sotuv yozilgan. Kassadan foydalaning."
      : `${o.manager_name ? clip(oneLine(o.manager_name), 40) : "Menejer"} bu buyurtmani Kassada ishga olgan. U yerda o'zgartiring.`;
    await Promise.all([answer(why, true), editOrSend(message, { text: orderCard(o), reply_markup: orderKeyboard(o) })]);
    return;
  }

  await answer("This button is out of date. Send /reports for a fresh list.");
}

// ---------------------------------------------------------------------------------------------
// Answers to the pupil
// ---------------------------------------------------------------------------------------------

/**
 * The plain-text start of the prompt "💬 Answer the pupil" posts. A staff message that replies
 * to a bot message starting this way is an answer to that report; nothing else is, so talking
 * about a report under its card never reaches the pupil by accident.
 */
const PROMPT = "💬 Answer to report #";

export function promptReportId(text: unknown): number | null {
  const m = /^💬 Answer to report #(\d+)(?!\d)/u.exec(typeof text === "string" ? text : "");
  return m ? Number(m[1]) : null;
}

function answerPrompt(r: ReportRow): string {
  const who = r.reporter ? clip(oneLine(r.reporter), 60) : r.user_id ? `User #${r.user_id}` : "the pupil";
  return [
    `<b>${esc(PROMPT)}${r.id}</b> · ${esc(clip(oneLine(r.subject), 80))}`,
    `👤 ${esc(who)}`,
    "",
    "Reply to <b>this message</b> with your answer. Text only. The pupil sees it in a popup the next " +
      "time they open the site, and in their notifications on the site and in the app.",
  ].join("\n");
}

/** True when the bot sent the message: a token is `<bot id>:<secret>`, so no getMe is needed. */
const fromThisBot = (from: any) => from?.is_bot === true && !!token() && String(from?.id ?? "") === token().split(":")[0];

/** A reply to an answer prompt. True when it was one (handled or refused), false otherwise. */
async function handleAnswer(message: any): Promise<boolean> {
  const parent = message?.reply_to_message;
  const id = promptReportId(parent?.text);
  if (id === null || !fromThisBot(parent?.from)) return false;
  if (!allowed(message?.chat?.id, message?.from)) return true;

  const chat_id = message.chat.id;
  const say = (text: string, reply_markup?: Keyboard) =>
    call("sendMessage", {
      chat_id,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
      ...(reply_markup ? { reply_markup } : {}),
    });

  const text = typeof message.text === "string" ? message.text.trim() : "";
  if (!text) {
    await say("Only text reaches the pupil. Reply to the prompt again with your answer written out.");
    return true;
  }
  const length = [...text].length;
  if (length > REPORT_REPLY_MAX) {
    await say(`Too long: ${length} characters, and an answer can be ${REPORT_REPLY_MAX}. Nothing was sent.`);
    return true;
  }

  const saved = await replyToReport(id, text);
  if (!saved) {
    await say(`Report #${id} no longer exists. Nothing was sent.`);
    return true;
  }
  const who = saved.reporter ? clip(oneLine(saved.reporter), 60) : `User #${saved.user_id}`;
  await say(`✅ Sent to ${esc(who)} · report #${id}\n<i>${esc(byLine(message.from))}</i>`, {
    inline_keyboard: [[{ text: "✅ Mark solved", callback_data: `rs:${id}:resolved` }, { text: "📋 Reports", callback_data: "rn" }]],
  });
  return true;
}

let botUsername: Promise<string | null> | null = null;
function ownUsername(): Promise<string | null> {
  botUsername ??= call("getMe", {}).then((me) => (me.ok && typeof me.result?.username === "string" ? me.result.username : null));
  return botUsername;
}

const HELP =
  "🤖 <b>Staff bot</b>\n\n" +
  "New website orders and error reports land here as cards. Press a card's buttons to set its " +
  "status — the card updates for everyone and shows who changed it. 💬 Answer the pupil posts a " +
  "prompt: reply to it, and the pupil sees your answer on the site and in the app.\n\n" +
  "/reports — unresolved error reports\n" +
  "/status — platform activity snapshot\n" +
  "/help — this message";

async function handleCommand(message: any): Promise<void> {
  const text = typeof message?.text === "string" ? message.text.trim() : "";
  const m = /^\/([A-Za-z_]+)(?:@([A-Za-z0-9_]+))?(?:\s|$)/.exec(text);
  if (!m) return;
  const command = m[1]!.toLowerCase();
  if (!["help", "start", "status", "reports", "errors"].includes(command)) return;
  if (!allowed(message?.chat?.id, message?.from)) return;
  // `/status@another_bot` in a shared group is not for us.
  if (m[2]) {
    const mine = await ownUsername();
    if (mine && mine.toLowerCase() !== m[2].toLowerCase()) return;
  }
  const chatId = message.chat.id;
  if (command === "status") return sendNew(chatId, await statusMessage());
  if (command === "reports" || command === "errors") return sendNew(chatId, await reportList("u", 0));
  return sendNew(chatId, {
    text: HELP,
    reply_markup: {
      inline_keyboard: [
        [{ text: "📋 Reports", callback_data: "rn" }, { text: "📊 Status", callback_data: "st" }],
        [{ text: "🗂 Open Kassa orders", url: `${siteUrl()}/kassa/orders` }],
      ],
    },
  });
}

/** One webhook update from the staff bot. Never throws: every failure is a quiet no-op. */
export async function handleReportUpdate(update: any): Promise<void> {
  try {
    if (update?.callback_query) return await handleCallback(update.callback_query);
    if (update?.message) {
      if (await handleAnswer(update.message)) return;
      return await handleCommand(update.message);
    }
  } catch (error) {
    console.warn(`[staff-bot] update failed: ${error instanceof Error ? error.message : String(error)}`);
    const cb = update?.callback_query;
    if (cb?.id) await call("answerCallbackQuery", { callback_query_id: cb.id, text: "Something went wrong. Try again." });
  }
}

/**
 * Points the staff bot at this deploy's /orders/webhook, with the secret the route checks.
 * Without this, nothing ever delivered the group's button presses: the buttons spun and did
 * nothing. It takes the bot's updates over, so the bot must not be polled anywhere else.
 */
export async function registerStaffWebhook(url: string): Promise<TgResult> {
  const secret = telegramWebhookSecret("order");
  if (!token()) return { ok: false, description: "No staff bot token configured" };
  if (!secret) return { ok: false, description: "No staff webhook secret available" };
  return call("setWebhook", { url, secret_token: secret, allowed_updates: ["message", "callback_query"] }, 15_000);
}

/** The "/" menu in the staff chats. Best-effort, at boot. */
export async function registerStaffCommands(): Promise<void> {
  const commands = [
    { command: "reports", description: "Unresolved error reports" },
    { command: "status", description: "Platform activity snapshot" },
    { command: "help", description: "What this bot does" },
  ];
  await Promise.all(staffChats().map((chat_id) => call("setMyCommands", { commands, scope: { type: "chat", chat_id } })));
}

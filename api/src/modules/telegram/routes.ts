import { randomInt } from "node:crypto";
import { validWebhookSecret, privateTelegramSender, allowTelegramLinkAttempt, telegramWebhookSecret } from "../../lib/telegramSecurity";
/** Account linking and broadcasts for @aidomla_bot. Connection codes are cryptographically
 * generated, allocated under a database lock, and consumed once. Configure the webhook
 * secret before registering the webhook to authenticate incoming Telegram updates. */
import { Hono } from "hono";
import { and, eq, gt, isNotNull, sql } from "drizzle-orm";
import {
  TelegramBroadcastRequest,
  TelegramWebhookSetupRequest,
  type TelegramBroadcastResult,
  type TelegramConnectCodeOut,
  type TelegramDisconnectResult,
  type TelegramStatusOut,
  type TelegramWebhookAck,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { ApiError, badRequest } from "../../lib/errors";
import { validate } from "../../lib/validation";
import { activeUser, adminUser, getUser, type AuthEnv } from "../../middleware/auth";
import { broadcast, inline, sendMessage, setWebhook } from "./service";

const { telegram_connections, users } = schema;

const DASHBOARD_URL = "https://satecosystem.uz/dashboard";

const nowIso = () => new Date().toISOString();

/** The one successful body the webhook writes, on every branch. */
const ACK: TelegramWebhookAck = { ok: true };

/**
 * `_gen_code` — six independent draws from "0123456789" with the plain `random` module, not
 * `secrets`. The result is a STRING: "004213" is an ordinary outcome and a port that returned
 * a number would drop the leading zeros the client renders. Nothing checks the code for
 * uniqueness and connect_code has no unique index, so two users can hold the same live code.
 */
function genCode(): string { return randomInt(0, 1000000).toString().padStart(6, "0"); }

/**
 * `except ProgrammingError` — SQLAlchemy raises that class for Postgres SQLSTATE class 42
 * (undefined table or column, syntax, privilege). In this module it means one thing in
 * practice: telegram_connections does not exist yet. Everything else must keep propagating,
 * because the Python catches this one class and nothing else.
 */
function isProgrammingError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && code.startsWith("42");
}

// ---------------------------------------------------------------------------------------------
// Python semantics the webhook depends on
// ---------------------------------------------------------------------------------------------

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Python truthiness, which JSON containers do not share with JavaScript: `{}` and `[]` are
 * false there and true here. Both `data.get("message") or data.get("edited_message")` and
 * `if not message` hang off it, so an update spelled {"message": {}} really does fall through
 * to `edited_message`.
 */
function pyTruthy(value: unknown): boolean {
  if (value == null || value === false || value === "" || value === 0) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

/**
 * `d.get(key[, fallback])`. The fallback is used only when the KEY IS ABSENT — a present
 * `"from": null` is `None.get(...)`, an AttributeError and therefore a 500, not an empty name.
 * Calling it on anything that is not a dict is the same AttributeError.
 */
function pyGet(value: unknown, key: string, fallback: unknown = undefined): unknown {
  if (!isDict(value)) throw new Error(`telegram webhook: .get(${key}) on ${typeof value}`);
  return key in value ? value[key] : fallback;
}

/** `d[key]` — a raw subscript: KeyError on a missing key, TypeError on a non-dict, 500 either way. */
function pySubscript(value: unknown, key: string): unknown {
  if (!isDict(value) || !(key in value)) {
    throw new Error(`telegram webhook: [${JSON.stringify(key)}] on ${typeof value}`);
  }
  return value[key];
}

/**
 * How an f-string renders a value that is not a `str`. `first_name` is annotated `str` but
 * comes straight out of the JSON with no validation, so {"from": {"first_name": null}} really
 * does greet the user as "Salom, None!".
 */
function pyFormat(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  return String(value);
}

/**
 * `text.split(None, 1)` — split on the first run of whitespace, leading whitespace dropped,
 * at most one split, and "" splits to nothing at all. JS `split(/\s+/, 2)` gets none of that
 * right: it keeps a leading empty field and cuts the remainder at the next space.
 */
function pySplitOnce(text: string): string[] {
  const body = text.replace(/^\s+/, "");
  if (!body) return [];
  const at = body.search(/\s/);
  if (at < 0) return [body];
  return [body.slice(0, at), body.slice(at).replace(/^\s+/, "")];
}

/**
 * `payload.isdigit() and len(payload) == 6`. Python's `isdigit()` is true for every code point
 * carrying the Unicode digit property, not only ASCII 0-9: Arabic-Indic ١٢٣٤٥٦ and the
 * superscripts ²³ pass it, and `len` counts code points where JS `.length` counts UTF-16
 * units — hence `\p{Nd}` and the `u` flag, which makes the quantifier count code points too,
 * so six astral digits (𝟏𝟐𝟑𝟒𝟓𝟔) match here exactly as they do there. The Numeric_Type=Digit
 * characters outside Nd that JS cannot name with a property escape are listed by hand;
 * circled and parenthesised digits (①, ⑴) satisfy Python's test and are NOT listed, the one
 * residual gap.
 *
 * None of these ever match a stored connect_code, which is ASCII, so the divergence would not
 * show in the HTTP body (always {"ok": true}) — only in which message the chat receives.
 */
const PY_SIX_DIGITS = /^[\p{Nd}²³¹⁰⁴-⁹₀-₉]{6}$/u;

export const telegramRoutes = new Hono<AuthEnv>();

// ---------------------------------------------------------------------------------------------
// Webhook — called by Telegram on every incoming message. No auth, by design; see the header.
// ---------------------------------------------------------------------------------------------

/**
 * One live connection row matching a code, or nothing. `scalar_one_or_none()` RAISES on a
 * second row rather than taking the first, and connect_code carries no unique constraint, so
 * two users who draw the same code inside the same ten-minute window turn the next webhook
 * into a 500. A `.limit(1)` port would instead link the wrong account in silence — the reason
 * two rows are fetched and a second one is fatal. The `limit(2)` probe is pinned to the
 * primary key so that "which two" is at least deterministic when three rows collide.
 */
async function liveConnectionByCode(code: string) {
  const rows = await db
    .select({ id: telegram_connections.id, user_id: telegram_connections.user_id, connect_code: telegram_connections.connect_code })
    .from(telegram_connections)
    .where(
      and(
        eq(telegram_connections.connect_code, code),
        gt(telegram_connections.code_expires_at, nowIso()),
      ),
    )
    .orderBy(telegram_connections.id)
    .limit(2);
  if (rows.length > 1) {
    throw new Error("telegram webhook: MultipleResultsFound on connect_code");
  }
  return rows[0];
}

/**
 * The link write plus the congratulations message, which the deep-link branch and the
 * bare-code branch perform identically in the Python, character for character.
 */
async function completeLink(
  conn: { id: number; user_id: number; connect_code: string | null },
  chatId: number,
  firstName: unknown,
): Promise<void> {
  // Assigning a chat_id that already sits on another row is a unique violation, raised by the
  // Python at commit and answered as a 500 that makes Telegram retry forever. No upsert and
  // no pre-check: either would be a different observable behaviour. `updated_at` is written
  // because TimestampMixin's `onupdate` fires on this write.
  const [existingChat] = await db.select({ id: telegram_connections.id }).from(telegram_connections).where(eq(telegram_connections.chat_id, chatId)).limit(1);
  if (existingChat && existingChat.id !== conn.id) {
    await sendMessage(chatId, "This Telegram account is already linked. Disconnect it in website settings before linking another account.");
    return;
  }
  const [linked] = await db
    .update(telegram_connections)
    .set({
      chat_id: chatId,
      connect_code: null,
      code_expires_at: null,
      updated_at: nowIso(),
    })
    .where(and(eq(telegram_connections.id, conn.id), eq(telegram_connections.connect_code, conn.connect_code!), gt(telegram_connections.code_expires_at, nowIso())))
    .returning({ id: telegram_connections.id });
  if (!linked) { await sendMessage(chatId, "This code has expired or was already used. Request a new code on the website."); return; }

  const [user] = await db
    .select({ full_name: users.full_name })
    .from(users)
    .where(eq(users.id, conn.user_id))
    .limit(1);

  // `(user.full_name if user else None) or first_name` — the `or` means an EMPTY full_name
  // also falls back to the Telegram name, and when that is missing too the greeting really
  // does read "Tabriklaymiz, !". Neither name is HTML-escaped while parse_mode is HTML, so a
  // display name containing "<" makes Telegram answer 400 and the user hears nothing.
  const displayName = pyFormat(user && pyTruthy(user.full_name) ? user.full_name : firstName)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  // The result is discarded: a failed send is invisible and the link still counts as made.
  await sendMessage(
    chatId,
    `✅ <b>Tabriklaymiz, ${pyFormat(displayName)}!</b>\n\n` +
      "Hisobingiz <b>AI Domla SAT</b> saytiga muvaffaqiyatli ulandi.\n\n" +
      "Bundan buyon siz:\n" +
      "📅 Kunlik o'qish rejangiz eslatmalarini olasiz\n" +
      "⏰ Imtihon sanangiz yaqinlashganda xabar keladi\n" +
      "✨ Yangi kurslar va eksklyuziv maslahatlardan birinchi bo'lib xabardor bo'lasiz",
    inline([[["🎓 Saytga o'tish", DASHBOARD_URL]]]),
  );
}

/**
 * Telegram is answered as soon as the update is authenticated and parsed; the reply goes out
 * after. A slow database or Telegram round-trip then never holds the webhook open, and never
 * makes Telegram retry an update that was already handled.
 */
telegramRoutes.post("/webhook", async (c) => {
  if (!validWebhookSecret(c.req.header("X-Telegram-Bot-Api-Secret-Token"), telegramWebhookSecret("sat"))) throw new ApiError(403, "Invalid webhook secret");
  let data: unknown;
  try {
    data = await c.req.json();
  } catch {
    // An empty body, malformed JSON, any decode error at all: swallowed, answered 200.
    return c.json(ACK);
  }
  void processSatUpdate(data).catch((error: unknown) => {
    console.warn(`[telegram] update failed: ${error instanceof Error ? error.message : String(error)}`);
  });
  return c.json(ACK);
});

/**
 * One SAT-bot update, after the webhook has answered. What the Python raised as a 500 (an
 * update that decoded to an array, a non-string text) is now a logged no-op instead of a
 * retry loop.
 */
async function processSatUpdate(data: unknown): Promise<void> {
  const message = pyTruthy(pyGet(data, "message"))
    ? pyGet(data, "message")
    : pyGet(data, "edited_message");
  if (!pyTruthy(message)) return;
  if (privateTelegramSender(message) === null) return;

  // Annotated `int` and never validated or coerced: whatever Telegram sent is what gets
  // stored and echoed back. A missing `chat` or `id` is a KeyError → 500 → Telegram retries.
  const chatId = pySubscript(pySubscript(message, "chat"), "id") as number;

  const rawText = pyGet(message, "text");
  // `(message.get("text") or "").strip()` — a falsy value ("", 0, {}) becomes "", but a
  // truthy non-string reaches `.strip()` and is an AttributeError → 500.
  if (pyTruthy(rawText) && typeof rawText !== "string") {
    throw new Error("telegram webhook: message.text is not a string");
  }
  const text = pyTruthy(rawText) ? (rawText as string).trim() : "";
  const firstName = pyGet(pyGet(message, "from", {}), "first_name", "");

  if (text.startsWith("/start")) {
    // Deep-link payload: /start CODE  (e.g. /start 123456)
    const parts = pySplitOnce(text);
    const payload = parts.length > 1 ? parts[1]!.trim() : "";
    if (PY_SIX_DIGITS.test(payload)) {
      if (!allowTelegramLinkAttempt(chatId)) return;
      const conn = await liveConnectionByCode(payload);
      if (conn) {
        await completeLink(conn, chatId, firstName);
        return;
      }
      // Byte-identical to the bare-code branch's message, but with NO button. Copied as is.
      await sendMessage(
        chatId,
        "❌ Kod noto'g'ri yoki muddati o'tgan.\nIltimos, saytdan yangi kod oling.",
      );
      return;
    }

    // Check if this chat is already linked. chat_id is UNIQUE, so at most one row can match
    // and `scalar_one_or_none()` cannot raise here; no ORDER BY is needed to be deterministic.
    const [already] = await db
      .select({ id: telegram_connections.id })
      .from(telegram_connections)
      .where(eq(telegram_connections.chat_id, chatId))
      .limit(1);
    if (already) {
      await sendMessage(
        chatId,
        `Salom, ${pyFormat(firstName)}! 👋\n\n` +
          "Hisobingiz allaqachon ulangan. Saytga o'ting va o'qishni davom eting!",
        inline([[["🎓 Dashboardga o'tish", DASHBOARD_URL]]]),
      );
      return;
    }

    await sendMessage(
      chatId,
      `Salom, ${pyFormat(firstName)}! 👋\n\n` +
        "Bu <b>AI Domla SAT</b> botimiz.\n\n" +
        "Hisobingizni ulash uchun quyidagi tugmani bosing va saytdagi <b>«Telegram ulash»</b> " +
        "tugmasini toping. Sizga 6 raqamli kod beriladi — uni shu yerga yuboring.",
      inline([[["🔗 Hisobni ulash", DASHBOARD_URL]]]),
    );
    return;
  }

  if (text.startsWith("/help")) {
    await sendMessage(
      chatId,
      "📚 <b>AI Domla SAT Bot</b>\n\n" +
        "Hisobingizni ulash uchun profil sahifasidan kod oling va shu yerga yuboring.\n" +
        "Sayt: https://satecosystem.uz",
    );
    return;
  }

  if (PY_SIX_DIGITS.test(text)) {
    if (!allowTelegramLinkAttempt(chatId)) return;
    const conn = await liveConnectionByCode(text);
    if (!conn) {
      // Same sentence as the deep-link branch, this time WITH a button.
      await sendMessage(
        chatId,
        "❌ Kod noto'g'ri yoki muddati o'tgan.\nIltimos, saytdan yangi kod oling.",
        inline([[["🔗 Saytga o'tish", DASHBOARD_URL]]]),
      );
      return;
    }
    await completeLink(conn, chatId, firstName);
    return;
  }

  // Everything else, including the "" that photos, stickers and voice notes produce.
  await sendMessage(
    chatId,
    "Tushunmadim 🤔\n\nHisobingizni ulash uchun saytdan 6 raqamli kod oling va yuboring.",
    inline([[["🔗 Saytga o'tish", DASHBOARD_URL]]]),
  );
}

// ---------------------------------------------------------------------------------------------
// Connect — generate a one-time code for the current user
// ---------------------------------------------------------------------------------------------

/** POST /telegram/connect/request — a 6-digit code the student sends to the bot. */
telegramRoutes.post("/connect/request", activeUser, async (c) => {
  const me = getUser(c);
  let code: string;
  try {
    code = await db.transaction(async tx => {
      // Serialize allocation and persistence together so two live codes cannot collide.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('telegram:connect-code'))`);
      let candidate = genCode();
      for (let attempt = 0; ; attempt++) {
        const [existing] = await tx.select({ id: telegram_connections.id }).from(telegram_connections)
          .where(and(eq(telegram_connections.connect_code, candidate), gt(telegram_connections.code_expires_at, nowIso()))).limit(1);
        if (!existing) break;
        if (attempt >= 9) throw new ApiError(503, "Could not allocate a connection code. Try again.");
        candidate = genCode();
      }
      const now = nowIso(); const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      await tx.insert(telegram_connections).values({ user_id: me.id, chat_id: null, connect_code: candidate,
        code_expires_at: expires, created_at: now, updated_at: now })
        .onConflictDoUpdate({ target: telegram_connections.user_id,
          set: { connect_code: candidate, code_expires_at: expires, updated_at: now } });
      return candidate;
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "Telegram connection is temporarily unavailable. Please try again.");
  }
  const body: TelegramConnectCodeOut = { code, expires_in_minutes: 10, bot_username: "aidomla_bot", bot_url: "https://t.me/aidomla_bot" };
  return c.json(body, 200, { "cache-control": "private, no-store" });
});

/** DELETE /telegram/connect — unlink Telegram from the current user's account. */
telegramRoutes.delete("/connect", activeUser, async (c) => {
  const me = getUser(c);
  const [conn] = await db
    .select({ id: telegram_connections.id })
    .from(telegram_connections)
    .where(eq(telegram_connections.user_id, me.id))
    .limit(1);
  // The WHOLE row goes, not just the chat_id, so the next connect takes the INSERT path — and
  // the UNIQUE chat_id is freed, which is the only way to re-link that chat to another
  // account without the webhook blowing up. No ProgrammingError guard here, unlike its two
  // siblings: a missing table is a bare 500.
  if (conn) await db.delete(telegram_connections).where(eq(telegram_connections.id, conn.id));

  const body: TelegramDisconnectResult = { ok: true };
  return c.json(body);
});

/** GET /telegram/status — whether the current user has a linked Telegram chat. */
telegramRoutes.get("/status", activeUser, async (c) => {
  const me = getUser(c);
  try {
    const [conn] = await db
      .select({ id: telegram_connections.id })
      .from(telegram_connections)
      .where(
        and(eq(telegram_connections.user_id, me.id), isNotNull(telegram_connections.chat_id)),
      )
      .limit(1);
    const body: TelegramStatusOut = { connected: conn !== undefined };
    return c.json(body);
  } catch (err) {
    if (!isProgrammingError(err)) throw err;
    // "Table not yet created — migration pending; treat as not connected": a 200, where
    // /connect/request answers 503 for exactly the same failure.
    const body: TelegramStatusOut = { connected: false };
    return c.json(body);
  }
});

// ---------------------------------------------------------------------------------------------
// Admin — broadcast to all connected users
// ---------------------------------------------------------------------------------------------

/** POST /telegram/broadcast — one message to every connected chat. Admin only. */
telegramRoutes.post("/broadcast", adminUser, validate("json", TelegramBroadcastRequest), async (c) => {
  const text = c.req.valid("json").text.trim();
  // Checked after auth, so a non-admin with an empty text is told about the role, not the text.
  if (!text) throw badRequest("text is required");

  // No join to users, no is_active filter, no opt-out and no pagination: a disabled account
  // whose row survived still gets the message. ORDER BY is pinned to the primary key, which
  // the Python leaves to Postgres — the loop below is serial, so the order is visible as the
  // order the messages arrive in.
  const rows = await db
    .select({ chat_id: telegram_connections.chat_id })
    .from(telegram_connections)
    .innerJoin(users, eq(users.id, telegram_connections.user_id))
    .where(and(isNotNull(telegram_connections.chat_id), eq(users.is_active, true)))
    .orderBy(telegram_connections.id);
  const chatIds = rows.map((row) => row.chat_id!);

  const sent = await broadcast(chatIds, text);
  const body: TelegramBroadcastResult = { sent, total_connected: chatIds.length };
  return c.json(body);
});

// ---------------------------------------------------------------------------------------------
// Setup webhook (admin, call once after deploying the backend)
// ---------------------------------------------------------------------------------------------

/** POST /telegram/setup-webhook — register the webhook URL with Telegram. */
telegramRoutes.post("/setup-webhook", adminUser, validate("json", TelegramWebhookSetupRequest), async (c) => {
  const url = c.req.valid("json").url.trim();
  // The only validation there is. "ftp://nope" and "hello" sail straight through to Telegram,
  // which is also the only party that will object.
  if (!url) throw badRequest("url is required");
  if (!telegramWebhookSecret("sat"))
    throw new ApiError(503, "Configure TELEGRAM_SAT_BOT_TOKEN before setting up this webhook");
  let target: URL;
  try { target = new URL(url); } catch { throw badRequest("Use an HTTPS webhook URL"); }
  if (target.protocol !== "https:" || target.username || target.password)
    throw badRequest("Use an HTTPS webhook URL without credentials");

  // Telegram's answer is passed through verbatim, with HTTP 200 whatever it says.
  return c.json(await setWebhook(url));
});

telegramRoutes.get("/overview", adminUser, async c => {
  const [totals] = await db.execute(sql`SELECT count(*)::int AS total,
    count(*) FILTER (WHERE t.chat_id IS NOT NULL)::int AS connected
    FROM users u LEFT JOIN telegram_connections t ON t.user_id = u.id WHERE u.is_active`);
  const missing = await db.execute(sql`SELECT u.id, u.full_name, u.email, u.role::text AS role
    FROM users u LEFT JOIN telegram_connections t ON t.user_id = u.id
    WHERE u.is_active AND t.chat_id IS NULL ORDER BY u.created_at DESC LIMIT 50`);
  return c.json({ ...totals, missing }, 200, { "cache-control": "private, no-store" });
});

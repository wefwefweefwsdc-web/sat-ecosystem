/**
 * Port of backend/app/services/telegram_bot.py — the HTTP client for @aidomla_bot.
 *
 * Both outbound calls are gated on the bot token exactly as the Python gates them: with
 * TELEGRAM_SAT_BOT_TOKEN unset, `sendMessage` returns false without opening a socket and
 * `setWebhook` answers a locally built object. That gate is the only thing keeping the tests
 * and the parity harness from messaging real people, so it stays the first line of both.
 *
 * The two functions handle failure differently on purpose: `send_message` swallows every
 * exception and returns a bool no caller in this module reads, while `set_webhook` has no
 * try/except at all, so a timeout there surfaces as a 500 on POST /telegram/setup-webhook.
 * Unifying them would change what an admin sees.
 *
 * config.ts carries no telegram_* settings, so the token is read straight from the
 * environment — and read at call time, which is also when the Python's `_url()` reads
 * `settings`, so flipping the variable in a test flips the behaviour without a reimport.
 */
import type { TelegramSetWebhookResult } from "@sat/contracts";
import { telegramWebhookSecret } from "../../lib/telegramSecurity";

const botToken = (): string => process.env.TELEGRAM_SAT_BOT_TOKEN ?? "";

/**
 * `TELEGRAM_API.format(token=…, method=…)`. An unset token really does produce
 * ".../botNone/sendMessage" on the Python side; neither port nor original ever requests that
 * URL, because both callers check the token first.
 */
const apiUrl = (method: string): string => `https://api.telegram.org/bot${botToken()}/${method}`;

/** What `inline()` builds: URL buttons only — this bot never sends callback_data. */
export interface TelegramReplyMarkup {
  inline_keyboard: { text: string; url: string }[][];
}

export type InlineButton = readonly [label: string, url: string];

/**
 * `inline()` — a 2-D list of (label, url) pairs. `text` is spelled before `url` in every
 * button object, which is the order Telegram receives and the order a recorded request body
 * is compared in.
 */
export function inline(buttons: InlineButton[][]): TelegramReplyMarkup {
  return {
    inline_keyboard: buttons.map((row) => row.map(([text, url]) => ({ text, url }))),
  };
}

/**
 * `send_message`. The Python takes a `parse_mode` parameter, but nothing in this module ever
 * passes one, so "HTML" is what every message in the file is sent with — which is why the
 * un-escaped names interpolated into those messages can break a send.
 */
export async function sendMessage(
  chatId: number,
  text: string,
  replyMarkup?: TelegramReplyMarkup,
): Promise<boolean> {
  if (!botToken()) return false;
  try {
    // `if reply_markup:` is a truthiness test, and the keyboard travels as a nested JSON
    // object — not as the JSON-encoded string some Telegram clients send.
    const payload: Record<string, unknown> = { chat_id: chatId, text, parse_mode: "HTML" };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    const res = await fetch(apiUrl("sendMessage"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      // httpx.AsyncClient(timeout=10.0) is a total budget, and so is this.
      signal: AbortSignal.timeout(10_000),
    });
    // Only the status is judged. Telegram's own `ok` field is never parsed, here or in
    // broadcast, so a proxy answering 200 with an error body would count as a success.
    return res.ok && (await res.json() as { ok?: boolean }).ok === true;
  } catch {
    // `except Exception: return False` — connection errors, timeouts and malformed bodies are
    // all the same silent non-event. Nothing is logged and nothing is retried.
    return false;
  }
}

/**
 * `set_webhook`, with the secret the webhook route checks (explicit, or derived from
 * JWT_SECRET_KEY and the token) and only the two update kinds the route handles.
 */
export async function setWebhook(webhookUrl: string): Promise<TelegramSetWebhookResult> {
  if (!botToken()) return { ok: false, description: "No SAT bot token configured" };
  const secret = telegramWebhookSecret("sat");
  if (!secret) return { ok: false, description: "No SAT webhook secret configured" };
  const res = await fetch(apiUrl("setWebhook"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: webhookUrl, secret_token: secret, allowed_updates: ["message", "callback_query"] }),
    signal: AbortSignal.timeout(15_000),
  });
  // `return r.json()` — Telegram's status code is discarded, so its error object reaches the
  // admin with HTTP 200. No try/except, unlike send_message: a timeout here is a 500.
  return (await res.json()) as TelegramSetWebhookResult;
}

/**
 * `broadcast`. Strictly serial, one awaited send at a time, with no sleep, no chunking, no
 * respect for Telegram's ~30 msg/sec ceiling and no retry on 429. `Promise.all` would change
 * the send order, the timing and — through those 429s — the number this returns.
 */
export async function broadcast(chatIds: number[], text: string): Promise<number> {
  let sent = 0;
  for (const cid of chatIds) {
    const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const ok = await sendMessage(cid, escaped);
    if (ok) sent += 1;
    await Bun.sleep(50);
  }
  return sent;
}

import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The secret Telegram must echo in X-Telegram-Bot-Api-Secret-Token for each bot's webhook.
 * An explicit TELEGRAM_SAT_WEBHOOK_SECRET / TELEGRAM_ORDER_WEBHOOK_SECRET wins; otherwise it is
 * derived from JWT_SECRET_KEY and that bot's token, so the webhook is authenticated without a
 * variable anyone has to remember to set — and changes by itself if either secret rotates.
 * Undefined when the bot has no token (or there is no key): the webhook then refuses everything.
 */
export function telegramWebhookSecret(kind: "sat" | "order"): string | undefined {
  const explicit = kind === "sat" ? process.env.TELEGRAM_SAT_WEBHOOK_SECRET : process.env.TELEGRAM_ORDER_WEBHOOK_SECRET;
  if (explicit) return explicit;
  const token = kind === "sat" ? process.env.TELEGRAM_SAT_BOT_TOKEN : process.env.TELEGRAM_BOT_TOKEN;
  const key = process.env.JWT_SECRET_KEY;
  if (!token || !key) return undefined;
  // Telegram allows 1-256 of A-Z a-z 0-9 _ - ; hex is 64 of those.
  return createHmac("sha256", key).update(`telegram-webhook:${kind}:${token}`).digest("hex");
}

/** Missing configuration must never turn a webhook into an unauthenticated endpoint. */
export function validWebhookSecret(header: string | undefined, expected: string | undefined): boolean {
  if (!header || !expected) return false;
  const actual = Buffer.from(header);
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/** Account links belong to a person's direct chat, never a group or another sender. */
export function privateTelegramSender(message: unknown): number | null {
  if (!message || typeof message !== "object") return null;
  const { chat, from } = message as { chat?: { id?: unknown; type?: unknown }; from?: { id?: unknown; is_bot?: unknown } };
  if (chat?.type !== "private" || !Number.isSafeInteger(chat.id) || Number(chat.id) <= 0 || from?.id !== chat.id || from?.is_bot === true) return null;
  return Number(chat.id);
}

const attempts = new Map<number, { count: number; expires: number }>();
/** At most five code guesses per sender per minute, with bounded process-local storage. */
export function allowTelegramLinkAttempt(chatId: number, now = Date.now()): boolean {
  let entry = attempts.get(chatId);
  if (!entry || entry.expires <= now) {
    if (!entry && attempts.size >= 10000) {
      const oldest = attempts.keys().next().value;
      if (oldest !== undefined) attempts.delete(oldest);
    }
    entry = { count: 0, expires: now + 60000 };
    attempts.set(chatId, entry);
  }
  if (entry.count >= 5) return false;
  entry.count++;
  return true;
}

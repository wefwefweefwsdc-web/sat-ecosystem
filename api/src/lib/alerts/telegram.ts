/**
 * The transport. One POST to Bot API `sendMessage`, and nothing else.
 *
 * Two deliberate differences from modules/telegram/service.ts, which is the platform's *other*
 * Telegram client:
 *
 *  - **No `parse_mode`.** That client hard-codes `"HTML"`, which is right for the messages it
 *    composes and fatal for these: a stack frame reads `at Object.<anonymous> (…)`, and Telegram
 *    rejects the whole message with 400 `can't parse entities` the moment it meets that `<`.
 *    Sent raw, an alert is delivered exactly as assembled and no escaping is needed anywhere.
 *  - **Its own token.** Alerts go to a different bot and a different chat from anything
 *    customer-facing; see the note on `TELEGRAM_ALERT_CHAT_ID` in config.ts.
 *
 * `sendMessage` is the only endpoint used, and the failure of one is never retried here — the
 * caller's queue decides what happens next.
 */

export type SendResult = {
  /** Telegram accepted the message. */
  ok: boolean;
  /** The HTTP status, or 0 when the request never completed (DNS, timeout, no network). */
  status: number;
  /** Seconds Telegram asked us to wait, from a 429's `parameters.retry_after`. */
  retryAfter: number | null;
};

/** Telegram's hard cap on a message is 4096 UTF-16 code units; the caller truncates below it. */
export const TELEGRAM_TEXT_LIMIT = 4096;

export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string,
): Promise<SendResult> {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: text.slice(0, TELEGRAM_TEXT_LIMIT),
      // A stack trace is not a link preview, and the alert should stay one screen tall.
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (res.ok) return { ok: true, status: res.status, retryAfter: null };

  let retryAfter: number | null = null;
  try {
    const body = (await res.json()) as { parameters?: { retry_after?: number } };
    const seconds = body?.parameters?.retry_after;
    if (typeof seconds === "number") retryAfter = seconds;
  } catch {
    // A non-JSON error body (a gateway page in front of the API) tells us nothing extra.
  }
  return { ok: false, status: res.status, retryAfter };
}

/**
 * Port of the Pydantic models in backend/app/api/v1/endpoints/telegram.py.
 *
 * There is barely any Pydantic to port: two one-field request bodies, and six routes of which
 * not one declares a `response_model` or a return annotation. So what reaches the wire is the
 * dict literal itself, run through `jsonable_encoder` with the keys in the order the Python
 * spells them — which is the order the interfaces below spell them. No route in this module
 * emits a datetime, so the `Z` versus `+00:00` question never arises here; a field added later
 * belongs to the bare-dict family and would have to use `+00:00`.
 */
import { z } from "zod";

/**
 * `BroadcastRequest` — a bare required `str`. No default, no min_length, no validator, so an
 * empty or whitespace-only text is a valid *body*; the handler strips it and answers
 * 400 "text is required" afterwards, well after admin auth has passed.
 *
 * Carries the module prefix because users.py has a `BroadcastRequest` of its own (subject +
 * body, for the admin email blast) and both land in the same barrel.
 */
export const TelegramBroadcastRequest = z.object({
  text: z.string().trim().min(1).max(4000),
});
export type TelegramBroadcastRequest = z.infer<typeof TelegramBroadcastRequest>;

/**
 * `WebhookSetupRequest` — `url: str`, deliberately NOT `HttpUrl`: no scheme check, no host
 * check, no https requirement. "hello" is accepted here and rejected by Telegram. Prefixed
 * for the same reason as the request above: the barrel is flat and shared.
 */
export const TelegramWebhookSetupRequest = z.object({
  url: z.string(),
});
export type TelegramWebhookSetupRequest = z.infer<typeof TelegramWebhookSetupRequest>;

/**
 * The only successful body `POST /telegram/webhook` ever writes, on every path it survives —
 * including the ones where the update did not parse or carried no message. Telegram reads any
 * 200 as "delivered", so this is also what stops it retrying.
 */
export interface TelegramWebhookAck {
  ok: boolean;
}

/** `POST /telegram/connect/request`. */
export interface TelegramConnectCodeOut {
  /** Six ASCII digits as a STRING: "004213" is an ordinary draw and the leading zeros are data. */
  code: string;
  /** A hardcoded 10 — not derived from the `code_expires_at` that was actually written. */
  expires_in_minutes: number;
  /** Hardcoded in the handler, not read from settings. */
  bot_username: string;
  bot_url: string;
}

/**
 * `DELETE /telegram/connect` — 200 with a body, never 204, and the same body whether or not
 * a row was actually deleted.
 */
export interface TelegramDisconnectResult {
  ok: boolean;
}

/** `GET /telegram/status` — true only when a row exists for the user AND its chat_id is not null. */
export interface TelegramStatusOut {
  connected: boolean;
}

/** `POST /telegram/broadcast`. `sent` counts HTTP 200s from Telegram, not `ok: true` bodies. */
export interface TelegramBroadcastResult {
  sent: number;
  total_connected: number;
}

/**
 * `POST /telegram/setup-webhook` hands back whatever `r.json()` gave it, verbatim: Telegram's
 * own keys in Telegram's own order, with HTTP 200 even when `ok` is false, because Telegram's
 * status code is discarded. With no bot token configured the body is built locally instead,
 * as {"ok": false, "description": "No SAT bot token configured"} in that order. A client
 * cannot use the HTTP status to detect failure — it has to read `ok`.
 */
export type TelegramSetWebhookResult = Record<string, unknown>;

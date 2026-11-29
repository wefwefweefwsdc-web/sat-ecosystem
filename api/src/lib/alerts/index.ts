/**
 * Crash alerts: when the server answers a request with a 500, say so in Telegram.
 *
 * The ask was "read the logs of the website and send all errors to a telegram bot". Reading logs
 * from the outside would mean a log drain, a parser and a second service; the server already
 * knows the moment it fails, so this reports from the inside instead. What arrives in the chat
 * is the same information the log line carries — class, message, the first frames, the route —
 * plus the request id needed to find that line.
 *
 * ## What counts as an error
 *
 * Exactly status **500**, and nothing else. Not `>= 500`: seven places in this codebase throw a
 * deliberate 502/503 in ordinary operation — `aiChat` when the AI provider is unreachable,
 * `analytics` when the study-plan generator has no key, `retag`, the Telegram proxy — and with
 * `AI_API_KEY` unset (which config.ts allows) that is an alert per chat message a student sends. A 503 from a
 * service we know is not configured is a fact about the deployment, not a crash. A 500 is always
 * a bug: either something threw that nobody expected, or somebody threw `serverError()` on a
 * path that was supposed to be impossible.
 *
 * Both shapes are caught. `reportError` is called from `lib/errors.ts` for anything that reached
 * `onError`, and `faultWatch()` catches the other kind — a handler that *returned* a 500 without
 * throwing, which is what the OCR proxy and `/static/ocr/*` do when the sidecar is down.
 *
 * ## Why it cannot hurt a request
 *
 * This sits in front of every route on the platform, including a student submitting an exam
 * module. So: `reportError` is synchronous, awaits nothing, and its entire body is inside a
 * try/catch with an empty handler. It composes a string, puts it on a queue and returns. The
 * network call happens on a promise nobody is holding.
 *
 * ## Why it cannot flood the chat
 *
 * Three valves in series, because a crash loop is exactly when this feature is at its most
 * dangerous and its least useful:
 *
 *  1. a **10-minute cooldown per fingerprint** (see fingerprint.ts) — the same bug hit a
 *     thousand times is one message;
 *  2. a **20-per-10-minutes budget** across all fingerprints — a deploy that broke six things at
 *     once still cannot empty the token bucket into somebody's phone;
 *  3. a **10-deep queue**, and Telegram's own 429 empties the bucket outright.
 *
 * Everything dropped by a valve is counted, and the count rides along on the next message that
 * does get through, so the chat never quietly under-reports.
 *
 * ## Armed vs disarmed
 *
 * With `TELEGRAM_ALERT_CHAT_ID` or `TELEGRAM_ALERT_BOT_TOKEN` unset, `reportError` returns at
 * its first line and nothing is composed, queued or sent. That is the shipped default and the
 * state every test run is pinned to (test/preload.ts).
 */
import type { Context, MiddlewareHandler } from "hono";
import { settings } from "../../config";
import { getRequestId } from "../../middleware/requestId";
import { fingerprint, firstAppFrame, stackPreview } from "./fingerprint";
import { redact } from "./redact";
import { sendTelegramMessage, TELEGRAM_TEXT_LIMIT } from "./telegram";

// ---------------------------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------------------------

type AlertConfig = { chatId: string; botToken: string };

const config: AlertConfig = {
  chatId: settings.telegram_alert_chat_id,
  botToken: settings.telegram_alert_bot_token,
};

export function alertsArmed(): boolean {
  return config.chatId !== "" && config.botToken !== "";
}

/** Only 500. See the note at the top of this file — this is not a typo for `>= 500`. */
const FAULT_STATUSES = new Set([500]);

const COOLDOWN_MS = 10 * 60_000;
const BUDGET = 20;
const BUDGET_WINDOW_MS = 10 * 60_000;
const QUEUE_MAX = 10;
const SEEN_MAX = 500;
/** Under Telegram's 4096 so the trailing meta line is never the part that gets cut. */
const TEXT_MAX = TELEGRAM_TEXT_LIMIT - 300;
/** Named so the line break survives a template literal being reflowed by a formatter. */
const NEWLINE = "\n";

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

type Sender = (botToken: string, chatId: string, text: string) => Promise<{
  ok: boolean;
  status: number;
  retryAfter: number | null;
}>;

/** fingerprint → when it was last reported. */
const seen = new Map<string, number>();
const queue: string[] = [];
/**
 * Contexts already reported. In hono's `compose`, the `onError` catch sits inside every
 * `dispatch`, so an outer middleware's `await next()` resolves normally with `c.res` already set
 * to the 500 that `onError` built. Without this, every thrown 500 would be reported twice: once
 * by `onError` and once by `faultWatch`.
 */
const reported = new WeakSet<object>();

let tokens = BUDGET;
let windowStartedAt = 0;
let suppressed = 0;
let pumping: Promise<void> | null = null;
let send: Sender = sendTelegramMessage;

// ---------------------------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------------------------

export type ErrorReport = {
  /** An Error, or anything else that was thrown. Never serialized wholesale — see `describe`. */
  error: unknown;
  /** Shown as the headline when `error` is not an Error (a returned 500, a failed migration). */
  title?: string;
  status?: number;
  method?: string;
  path?: string;
  /**
   * Replaces the `500 GET /path` line. Only the browser reporter uses it: a crash in the SPA has
   * no status code of its own, and printing an invented one beside a route would read as if the
   * API had answered something it never answered.
   */
  headline?: string;
};

/**
 * Never `JSON.stringify(err)`: a thrown value that is not an Error is very often a driver's
 * result object or a parsed request body, and the whole point of the field allow-list below is
 * that only fields we named can reach the chat.
 */
function describe(error: unknown, title: string | undefined): {
  name: string;
  message: string;
  frames: string[];
  frame: string | null;
} {
  if (error instanceof Error) {
    return {
      name: error.name || "Error",
      message: error.message || "(no message)",
      frames: stackPreview(error.stack),
      frame: firstAppFrame(error.stack),
    };
  }
  if (typeof error === "string") {
    return { name: title ?? "Fault", message: error, frames: [], frame: null };
  }
  return {
    name: title ?? "Fault",
    message: `a non-Error value was thrown (${typeof error})`,
    frames: [],
    frame: null,
  };
}

/** `{id, role}` is the whole allow-list. No email, no name, no IP. */
function userOf(c: Context | undefined): { id: number; role: string } | null {
  if (!c) return null;
  try {
    const user = c.get("user" as never) as { id?: unknown; role?: unknown } | undefined;
    if (!user || typeof user.id !== "number") return null;
    return { id: user.id, role: typeof user.role === "string" ? user.role : "?" };
  } catch {
    return null;
  }
}

const stamp = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Tashkent",
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function host(): string {
  return (process.env.RAILWAY_PUBLIC_DOMAIN ?? settings.frontend_url)
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
}

function compose(report: ErrorReport, c: Context | undefined): string {
  const { name, message, frames } = describe(report.error, report.title);
  const status = report.status ?? 500;
  const route = `${report.method ?? "-"} ${report.path ?? "-"}`;

  const meta: string[] = [];
  const user = userOf(c);
  if (user) meta.push(`user ${user.id} (${user.role})`);
  const rid = c ? getRequestId(c) : null;
  if (rid) meta.push(`req ${rid}`);
  meta.push(stamp.format(new Date()));

  const lines = [
    `🔴 ${host()} · ${settings.environment}`,
    report.headline ?? `${status} ${route}`,
    "",
    `${name}: ${message}`,
    ...frames,
    "",
    meta.join(" · "),
  ];

  // Redaction is the last thing that happens to the finished string, so a secret that only
  // appears across the join of two fields is still caught. The suppressed tally is *not* added
  // here: this message may still be dropped by the queue cap a moment later, and a tally that
  // left with a message nobody received would be a tally nobody ever sees.
  return redact(lines.join("\n")).slice(0, TEXT_MAX);
}

/**
 * The one entry point. Synchronous, returns void, and swallows everything: an alerter that can
 * throw is a worse bug than the bug it was reporting.
 */
export function reportError(report: ErrorReport, c?: Context): void {
  try {
    if (c) {
      if (reported.has(c)) return;
      reported.add(c);
    }
    if (!alertsArmed()) return;

    const { name, message, frame } = describe(report.error, report.title);
    const route = `${report.method ?? "-"} ${report.path ?? "-"}`;
    const key = fingerprint({ name, message, frame, route });

    const now = Date.now();
    const last = seen.get(key);
    if (last !== undefined && now - last < COOLDOWN_MS) return;
    if (!takeToken(now)) {
      suppressed += 1;
      return;
    }

    seen.set(key, now);
    trimSeen(now);
    enqueue(compose(report, c));
  } catch {
    // Deliberately empty. Nothing in here is worth a failed request or an unhandled rejection.
  }
}

/**
 * Catches the 500s that were *returned* rather than thrown — `modules/ocr/routes.ts` when the
 * sidecar refuses, and `static.ts` passing a sidecar response straight through. Those never
 * reach `onError`, so without this they would be the one class of failure the chat never hears
 * about. Mounted after the rate limiter so a 429 is not mistaken for one.
 */
export function faultWatch(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    try {
      if (!FAULT_STATUSES.has(c.res.status)) return;
      if (reported.has(c)) return;
      reportError(
        {
          error: "the handler returned this status without throwing",
          title: "Returned500",
          status: c.res.status,
          method: c.req.method,
          path: c.req.path,
        },
        c,
      );
    } catch {
      // As above.
    }
  };
}

// ---------------------------------------------------------------------------------------------
// Valves
// ---------------------------------------------------------------------------------------------

function takeToken(now: number): boolean {
  if (now - windowStartedAt >= BUDGET_WINDOW_MS) {
    tokens = BUDGET;
    windowStartedAt = now;
  }
  if (tokens <= 0) return false;
  tokens -= 1;
  return true;
}

/**
 * The cooldown map is the only unbounded thing here — a bug whose message varies in a way
 * `normalizeMessage` does not flatten would add a key per occurrence. Expired keys go first;
 * if that is not enough, the oldest do.
 */
function trimSeen(now: number): void {
  if (seen.size <= SEEN_MAX) return;
  for (const [key, at] of seen) {
    if (now - at >= COOLDOWN_MS) seen.delete(key);
  }
  if (seen.size <= SEEN_MAX) return;
  const excess = seen.size - SEEN_MAX;
  let dropped = 0;
  for (const key of seen.keys()) {
    seen.delete(key);
    if (++dropped >= excess) break;
  }
}

// ---------------------------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------------------------

function enqueue(text: string): void {
  if (queue.length >= QUEUE_MAX) {
    suppressed += 1;
    return;
  }
  queue.push(withTally(text));
  void pump();
}

/**
 * The running count of what the valves dropped, attached to the first message that actually
 * makes it into the queue and cleared only then. Adding it any earlier loses the count on
 * exactly the burst it was there to describe: a message composed and then refused by the queue
 * cap would carry the tally out with it and nobody would ever read it.
 */
function withTally(text: string): string {
  if (suppressed === 0) return text;
  const line = `(+${suppressed} further error${suppressed === 1 ? "" : "s"} not sent)`;
  suppressed = 0;
  return [text, line].join(NEWLINE).slice(0, TEXT_MAX);
}

/**
 * One sender at a time, so the bot API sees a serial stream rather than a burst it would answer
 * with a 429. A send that throws (no network, DNS gone, timeout) drops its message rather than
 * retrying: the container that cannot reach Telegram is usually the container in trouble, and a
 * retry loop there is one more thing failing.
 */
function pump(): Promise<void> {
  if (pumping) return pumping;

  pumping = (async () => {
    try {
      while (queue.length > 0) {
        const text = queue[0]!;
        let result;
        try {
          result = await send(config.botToken, config.chatId, text);
        } catch {
          queue.shift();
          continue;
        }

        if (result.status === 429) {
          // Telegram is telling us to stop. Arguing with it gets the bot limited harder, so drop
          // what is queued and spend the rest of the window silent; `suppressed` records it.
          suppressed += queue.length;
          queue.length = 0;
          tokens = 0;
          windowStartedAt = Date.now();
          break;
        }

        queue.shift();
        if (!result.ok) {
          console.error(`[alerts] Telegram rejected the message (HTTP ${result.status})`);
        }
      }
    } finally {
      pumping = null;
      // A message enqueued between the loop's last check and this line would otherwise wait for
      // the next error to carry it out.
      if (queue.length > 0) void pump();
    }
  })();

  return pumping;
}

/**
 * Wait for the queue to drain, but never past `timeoutMs`. Called first in the shutdown drain:
 * the error that is killing this container is the one most worth delivering, and it is sitting
 * in memory.
 */
export async function flushAlerts(timeoutMs = 1500): Promise<void> {
  if (!pumping && queue.length === 0) return;
  if (!pumping && queue.length > 0) void pump();

  // The deadline timer is *not* unref'd — this is the one place the process should be held
  // open, and only for as long as the wait actually needs. It is cleared the moment the queue
  // drains, so a fast flush does not keep the loop alive for the rest of the timeout.
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        while (pumping) await pumping;
      })(),
      new Promise<void>((resolve) => {
        deadline = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (deadline !== undefined) clearTimeout(deadline);
  }
}

/** Unref'd, like the rate-limit sweeper: a housekeeping timer never holds the process open. */
export function startAlertSweeper(intervalMs = 60_000) {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, at] of seen) {
      if (now - at >= COOLDOWN_MS) seen.delete(key);
    }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

/**
 * Said out loud at boot, because "armed" and "disarmed" look identical from the outside until
 * the day something breaks and nobody hears about it.
 */
export function logAlertStatus(): void {
  if (alertsArmed()) {
    console.log(`[alerts] error alerts → Telegram chat ${config.chatId}`);
  } else {
    console.log(
      "[alerts] error alerts are off — set TELEGRAM_ALERT_CHAT_ID and TELEGRAM_ALERT_BOT_TOKEN to enable them.",
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Test hooks
// ---------------------------------------------------------------------------------------------

export function configureAlerts(next: Partial<AlertConfig>): void {
  if (next.chatId !== undefined) config.chatId = next.chatId;
  if (next.botToken !== undefined) config.botToken = next.botToken;
}

export function setAlertSender(next: Sender | null): void {
  send = next ?? sendTelegramMessage;
}

export function resetAlerts(): void {
  seen.clear();
  queue.length = 0;
  // A pump whose sender never settles would otherwise make every later flush wait out its
  // deadline. Detaching it is safe: the queue it was draining is gone.
  pumping = null;
  tokens = BUDGET;
  windowStartedAt = 0;
  suppressed = 0;
  config.chatId = settings.telegram_alert_chat_id;
  config.botToken = settings.telegram_alert_bot_token;
  send = sendTelegramMessage;
}

export function alertStats(): { queued: number; tokens: number; suppressed: number; seen: number } {
  return { queued: queue.length, tokens, suppressed, seen: seen.size };
}

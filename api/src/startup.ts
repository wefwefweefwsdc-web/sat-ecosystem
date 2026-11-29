/**
 * What FastAPI did in its lifespan hook (backend/app/main.py:12-130), for the two blocks that
 * still belong to this process.
 *
 * The other two have new homes. The OCR job resume moved to the sidecar, which is now the only
 * service that can run a pipeline at all. The `telegram_connections` DDL moved into the
 * migration list (db/migrations.ts), where a CREATE TABLE always belonged — running it from a
 * startup hook meant a database that had never met the old app would never get the table.
 *
 * What is left is the pair of effects that are about *this* deploy: pointing Telegram at this
 * deploy's webhook URL, and saying out loud when a production deploy is still wired to Payme's
 * sandbox. Both are best-effort and neither can stop the server from booting — the Python
 * wrapped each in its own try/except, because a bot that cannot be reached is not a reason to
 * refuse to serve an exam.
 *
 * Telegram's two variables are read straight from the environment rather than from config.ts,
 * for the same reason modules/telegram/service.ts reads the token there: they are not in the
 * Zod schema, and adding them would make an unset token a boot failure instead of a no-op.
 */
import { settings } from "./config";
import { tierPrices } from "./lib/tierPrices";
import { logAlertStatus } from "./lib/alerts";
import { setWebhook } from "./modules/telegram/service";
import { registerStaffCommands, registerStaffWebhook } from "./modules/reports/telegram";

/** `if settings.environment == "production":` — the check is on the setting, not on NODE_ENV. */
function warnAboutPaymeMode(): void {
  if (settings.environment !== "production") return;

  if (settings.payme_test_mode) {
    console.warn(
      "[startup] PAYME_TEST_MODE is true in production — checkout points at " +
        "test.paycom.uz and no real payments will be collected. Set PAYME_TEST_MODE=false.",
    );
  } else if (!(settings.payme_merchant_id && settings.payme_key)) {
    console.warn(
      "[startup] Payme is in production mode but PAYME_MERCHANT_ID/PAYME_KEY are unset " +
        "— checkout links are broken and every webhook will be rejected.",
    );
  } else {
    console.log("[startup] Payme: production mode, credentials configured.");
  }
}

/**
 * Telegram ignores a repeated setWebhook with the same URL, so this is safe on every boot and
 * on every replica. The URL is chosen the way the Python chose it: an explicit override first,
 * then the domain Railway injects into the container, then the configured frontend origin.
 */
async function registerTelegramWebhook(): Promise<void> {
  if (!process.env.TELEGRAM_SAT_BOT_TOKEN) return;

  const override = process.env.TELEGRAM_WEBHOOK_URL;
  const railwayDomain = process.env.RAILWAY_PUBLIC_DOMAIN;
  const url = override
    ? override
    : railwayDomain
      ? `https://${railwayDomain}/api/v1/telegram/webhook`
      : `${settings.frontend_url.replace(/\/+$/, "")}/api/v1/telegram/webhook`;

  try {
    const result = await setWebhook(url);
    console.log(`[startup] Telegram webhook → ${url}: ${JSON.stringify(result)}`);
  } catch (err) {
    // `set_webhook` has no try/except of its own; this is the caller's, exactly as in main.py.
    console.warn(`[startup] Telegram webhook setup failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * The staff bot (orders + error reports in the team group) gets the same treatment: its
 * webhook was never registered anywhere, which is why the group's buttons did nothing.
 * TELEGRAM_ORDER_WEBHOOK_URL overrides the address; a staff bot that is also the SAT bot is
 * left alone, since one bot can only have one webhook.
 *
 * Unlike the SAT bot there is no fallback to FRONTEND_URL: a developer's .env carries the same
 * staff-bot token as production, and a laptop must never take the live group's buttons over.
 * Without an explicit override it runs only on a production deploy with a Railway domain.
 */
async function registerStaffBotWebhook(): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !process.env.TELEGRAM_ORDER_CHAT_ID) return;
  if (token === process.env.TELEGRAM_SAT_BOT_TOKEN) {
    console.warn("[startup] TELEGRAM_BOT_TOKEN is the SAT bot's token; staff-group buttons need their own bot");
    return;
  }
  const override = process.env.TELEGRAM_ORDER_WEBHOOK_URL;
  const railwayDomain = process.env.RAILWAY_PUBLIC_DOMAIN;
  const url = override
    ? override
    : railwayDomain && (settings.environment === "production" || process.env.RAILWAY_ENVIRONMENT_NAME === "production")
      ? `https://${railwayDomain}/api/v1/orders/webhook`
      : "";
  if (!url.startsWith("https://")) {
    if (override) console.warn("[startup] Staff bot webhook skipped: TELEGRAM_ORDER_WEBHOOK_URL must be https");
    return;
  }
  const [result] = await Promise.all([registerStaffWebhook(url), registerStaffCommands()]);
  console.log(`[startup] Staff bot webhook → ${url}: ${result.ok ? "ok" : (result.description ?? "failed")}`);
}

/**
 * Called from index.ts once the port is bound. FastAPI ran this before accepting requests,
 * which meant a slow Telegram round-trip delayed the health check with it; there is nothing in
 * here a request depends on, so it runs alongside the first ones instead. Awaited as a whole so
 * the two log lines land in boot order, the way they read in the old container's logs.
 */
export async function runStartupTasks(): Promise<void> {
  warnAboutPaymeMode();
  // Said out loud because armed and disarmed look identical from the outside until the day
  // something breaks and nobody hears about it.
  logAlertStatus();
  // The plan prices live in crm_products; read them once now so the synchronous helpers
  // (promo-code bounds, the offer's percent) start from the database's answer.
  await tierPrices();
  await Promise.all([registerTelegramWebhook(), registerStaffBotWebhook()]);
}

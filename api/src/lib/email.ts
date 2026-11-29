/**
 * Port of backend/app/services/email_service.py (Resend over plain HTTP).
 * Same "not configured → log and skip" behaviour, same subject lines and HTML.
 */
import { and, eq, sql } from "drizzle-orm";
import { GENERATED_ACCOUNT_DEFAULT_DOMAIN } from "@sat/contracts";
import { settings } from "../config";
import { db, schema } from "../db/client";
import { pgErrorOf } from "./pgError";
import { listUnsubscribeHeaders, unsubscribePageUrl } from "./unsubscribe";

const { generated_account_batches: batches } = schema;

/**
 * Whether `to` is a login the account generator made - an address with no inbox behind it.
 *
 * `17@satecosystem.com` is written on a board, not typed into a mail client, and the platform
 * does not own `satecosystem.com`: it does not resolve. Whoever registers it would receive every
 * reset link sent to a generated login and could take the account over. So nothing is mailed to
 * one, whatever asks - password reset, broadcast, score report.
 *
 * The default domain is skipped whole, because no real mailbox can exist on it. Any other domain
 * is skipped address by address, from the batches' own lists: an admin who once generated on a
 * real domain must not thereby silence every real user on it.
 *
 * A failed lookup is logged by SQLSTATE only and falls back to the domain rule, which is the part
 * that guards the takeover.
 */
export async function isGeneratedLogin(to: string): Promise<boolean> {
  const address = to.trim().toLowerCase();
  const domain = address.slice(address.lastIndexOf("@") + 1);
  if (domain === GENERATED_ACCOUNT_DEFAULT_DOMAIN) return true;
  try {
    const [hit] = await db
      .select({ id: batches.id })
      .from(batches)
      .where(and(eq(batches.domain, domain), sql`${batches.emails} @> jsonb_build_array(${address}::text)`))
      .limit(1);
    return hit !== undefined;
  } catch (e) {
    console.error(`[EMAIL] generated-login check failed: SQLSTATE ${pgErrorOf(e)?.code ?? "unknown"}`);
    return false;
  }
}

/**
 * What became of one message. `sendEmail` throws this away, as the Python did; a caller that
 * has to know - the free-week reminders, which record who was mailed - reads it.
 *
 * `failed` carries Resend's own error `name` (`rate_limit_exceeded`, `daily_quota_exceeded`,
 * `validation_error`, ...) so the caller can tell "slow down" from "stop for today" from "this
 * address is bad". `status` is null when no answer came back at all (timeout, DNS, reset).
 */
export type EmailOutcome =
  | { status: "sent"; id: string | null }
  | { status: "skipped"; reason: "generated_login" | "not_configured" }
  | { status: "failed"; http_status: number | null; name: string | null; message: string };

export interface EmailExtras {
  /** The plain-text part. Mail clients that cannot show HTML show this instead. */
  text?: string;
  /**
   * Resend keeps an `Idempotency-Key` for 24 hours and answers a repeat with the first message
   * instead of sending a second. Worth passing whenever a retry of the same logical email is
   * possible.
   */
  idempotencyKey?: string;
  /** Extra message headers - for a bulk email, lib/unsubscribe.ts's `List-Unsubscribe` pair. */
  headers?: Record<string, string>;
}

/** The single sender. Every email the API sends goes through here and its generated-login guard. */
export async function deliverEmail(
  to: string,
  subject: string,
  html: string,
  extras: EmailExtras = {},
): Promise<EmailOutcome> {
  if (await isGeneratedLogin(to)) {
    console.log("[EMAIL] skipped: generated login");
    return { status: "skipped", reason: "generated_login" };
  }
  if (!settings.resend_api_key) {
    console.log(`[EMAIL] Resend not configured. Would send to ${to}: ${subject}`);
    return { status: "skipped", reason: "not_configured" };
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${settings.resend_api_key}`,
    "Content-Type": "application/json",
  };
  if (extras.idempotencyKey) headers["Idempotency-Key"] = extras.idempotencyKey;
  const payload: Record<string, unknown> = { from: settings.smtp_from, to: [to], subject, html };
  if (extras.text) payload["text"] = extras.text;
  if (extras.headers && Object.keys(extras.headers).length > 0) payload["headers"] = extras.headers;

  let res: Response;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[EMAIL ERROR] Resend unreachable: ${message}`);
    return { status: "failed", http_status: null, name: null, message };
  }

  const raw = await res.text();
  let body: { id?: unknown; name?: unknown; message?: unknown } = {};
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    // A proxy's HTML error page, or nothing at all. The status still says what happened.
  }
  if (res.status >= 400) {
    console.error(`[EMAIL ERROR] Resend failed ${res.status}: ${raw}`);
    return {
      status: "failed",
      http_status: res.status,
      name: typeof body.name === "string" ? body.name : null,
      message: typeof body.message === "string" ? body.message : `HTTP ${res.status}`,
    };
  }
  console.log(`[EMAIL] Sent to ${to}: ${subject}`);
  return { status: "sent", id: typeof body.id === "string" ? body.id : null };
}

/**
 * Fire and forget, with the Python's behaviour kept: a refusal from Resend is logged and
 * swallowed, but a request that never got an answer still throws, because the score-report
 * route turns exactly that into its 500 and the reset route catches it.
 */
export async function sendEmail(to: string, subject: string, html: string): Promise<void> {
  const outcome = await deliverEmail(to, subject, html);
  if (outcome.status === "failed" && outcome.http_status === null) throw new Error(outcome.message);
}

export async function sendPasswordResetEmail(to: string, token: string): Promise<void> {
  const resetUrl = `${settings.frontend_url}/reset-password?token=${token}`;
  const html = `
    <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px;">
      <h2 style="color:#4f46e5;">SAT Ecosystem</h2>
      <h3>Password Reset Request</h3>
      <p>Click the button below to reset your password. This link expires in <strong>1 hour</strong>.</p>
      <a href="${resetUrl}"
         style="display:inline-block;padding:12px 28px;background:#4f46e5;color:white;
                border-radius:8px;text-decoration:none;font-weight:600;margin:16px 0;">
        Reset Password
      </a>
      <p style="color:#64748b;font-size:13px;">
        If you didn't request this, you can safely ignore this email.<br>
        Link: <a href="${resetUrl}">${resetUrl}</a>
      </p>
    </div>
  `;
  await sendEmail(to, "Reset your SAT Platform password", html);
}

/**
 * One copy of the admin's broadcast. A bulk email, so it carries the recipient's own unsubscribe
 * link and one-click header; the caller has already left out whoever opted out.
 */
export async function sendBroadcastEmail(
  to: { id: number; email: string },
  subject: string,
  html: string,
): Promise<void> {
  const link = unsubscribePageUrl(to.id);
  const footer =
    `<p style="margin-top:32px;font-size:12px;color:#94a3b8;">` +
    `Bunday xatlarni olishni istamasangiz: <a href="${link}" style="color:#94a3b8;">obunadan chiqish</a></p>`;
  const outcome = await deliverEmail(to.email, subject, html + footer, { headers: listUnsubscribeHeaders(to.id) });
  if (outcome.status === "failed" && outcome.http_status === null) throw new Error(outcome.message);
}

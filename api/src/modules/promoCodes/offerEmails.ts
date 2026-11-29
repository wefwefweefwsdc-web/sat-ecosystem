/**
 * The discount email (Begzod: "email every subscriber that a 95% discount has been given to
 * them"): one email to each pupil, once, ever, saying Standard is theirs at Rule 2's percent off
 * - and, for a pupil who has not had it yet, that their first visit opens every video for the
 * 24-hour entry trial (./entryTrial).
 *
 * Who gets it: an active student with an inbox (a generated login has none, lib/email.ts), no
 * live access from anything but a trial (a payer is not sold a discount on what they already
 * have), no personal discount or Rule 2's shared code already spent (there is never a second
 * one), and no earlier copy of this email - the unique index on `offer_emails.user_id` makes that
 * last one a database rule.
 *
 * What it promises is only what the platform will do. The percent, both prices and the shared
 * code, when one is set, are read from Rule 2 at send time, and the routes refuse to send while Rule 2 is Off, because Rule 2 is what
 * mints the code. The free day is promised only while the entry switch is On and only to a pupil
 * whose `entry_trial_at` is still null.
 *
 * How it sends is reminders.ts, unchanged: claim the row, send with an Idempotency-Key, record
 * Resend's id or release the row. A crash between claim and record leaves the pupil un-retried -
 * at most once, because a pupil mailed twice is worse than one not mailed. A run is the admin's
 * screen calling `/send` again and again with the cursor it was handed.
 */
import { and, eq, isNull } from "drizzle-orm";
import {
  GENERATED_ACCOUNT_DEFAULT_DOMAIN,
  type OfferEmailSummary,
  type TrialReminderFailure,
  type TrialReminderSendRequest,
  type TrialReminderSendResponse,
  type TrialReminderSendToResult,
} from "@sat/contracts";
import type { EmailOutcome } from "../../lib/email";
import { settings } from "../../config";
import { db, schema, sql as rawSql } from "../../db/client";
import { deliverEmail } from "../../lib/email";
import { renderOfferEmail } from "../../lib/offerEmail";
import { listUnsubscribeHeaders, unsubscribePageUrl } from "../../lib/unsubscribe";
import { iso } from "../../lib/serialize";
import { tierPrices } from "../../lib/tierPrices";
import { POST_TRIAL_OFFER_DAYS } from "./offer";
import { ENTRY_TRIAL_HOURS, promoRules } from "./rules";

const { offer_emails } = schema;

/** The same floor between two sends as the reminders, for the same shared Resend allowance. */
const SEND_SPACING_MS = 150;

/** A run gives up on the provider after this many failures in a row with no answer at all. */
const MAX_CONSECUTIVE_TRANSPORT_FAILURES = 3;

/** How many addresses one "send to these pupils" may name. It is for checking, not for sending. */
export const OFFER_SEND_TO_LIMIT = 20;

interface AudienceRow {
  user_id: number;
  email: string;
  full_name: string | null;
  /** Never had the entry trial: their next visit opens the day, if the switch is On. */
  day_due: boolean;
  emailed: boolean;
  paying: boolean;
  offer_used: boolean;
  /** Asked for no more bulk email (lib/unsubscribe.ts). */
  unsubscribed: boolean;
  no_inbox: boolean;
}

/** A pupil has spent Rule 2's shared code, as SQL, or FALSE when none is set. */
function sharedCodeSpent(codeId: number | null, userId: ReturnType<typeof rawSql>, since?: ReturnType<typeof rawSql>) {
  if (codeId === null) return rawSql`FALSE`;
  return rawSql`EXISTS (
    SELECT 1 FROM promo_redemptions r
     WHERE r.user_id = ${userId}
       AND r.promo_code_id = ${codeId}
       AND r.released_at IS NULL
       ${since ? rawSql`AND r.redeemed_at >= ${since}` : rawSql``}
  )`;
}

/**
 * Every active pupil and the five facts that can rule them out. `no_inbox` is isGeneratedLogin()
 * in SQL, as in reminders.ts, so the screen's counts and the sender agree; deliverEmail's own
 * check still guards the send.
 */
async function audience(only: { userIds?: number[]; anyRole?: boolean } = {}) {
  const codeId = (await promoRules()).post_trial_code_id;
  return rawSql<AudienceRow[]>`
    SELECT u.id AS user_id,
           u.email,
           u.full_name,
           (u.entry_trial_at IS NULL) AS day_due,
           EXISTS (SELECT 1 FROM offer_emails e WHERE e.user_id = u.id) AS emailed,
           EXISTS (
             SELECT 1 FROM subscriptions s
              WHERE s.user_id = u.id
                AND s.status = 'ACTIVE'
                AND s.plan <> 'FREE'
                AND s.payment_provider IS DISTINCT FROM 'trial'
                AND (s.expires_at IS NULL OR s.expires_at > now())
           ) AS paying,
           (EXISTS (
             SELECT 1 FROM promo_codes p
              WHERE p.owner_user_id = u.id
                AND p.kind = 'discount'
                AND (p.used_at IS NOT NULL OR p.used_by_user_id IS NOT NULL)
           ) OR ${sharedCodeSpent(codeId, rawSql`u.id`)}) AS offer_used,
           EXISTS (SELECT 1 FROM email_unsubscribes x WHERE x.user_id = u.id) AS unsubscribed,
           (
             substring(lower(trim(u.email)) FROM '@([^@]*)$') = ${GENERATED_ACCOUNT_DEFAULT_DOMAIN}
             OR EXISTS (
               SELECT 1 FROM generated_account_batches b
                WHERE b.domain = substring(lower(trim(u.email)) FROM '@([^@]*)$')
                  AND b.emails @> jsonb_build_array(lower(trim(u.email)))
             )
           ) AS no_inbox
      FROM users u
     WHERE u.is_active
       ${only.anyRole ? rawSql`` : rawSql`AND u.role = 'STUDENT'`}
       ${only.userIds ? rawSql`AND u.id = ANY(${only.userIds}::int[])` : rawSql``}
  `;
}

const eligible = (r: AudienceRow) => !r.emailed && !r.paying && !r.offer_used && !r.unsubscribed && !r.no_inbox;

/** What the email says, read from the rules at the moment it is rendered. */
interface Terms {
  offer_enabled: boolean;
  percent: number;
  /** Rule 2's shared code, or null when each pupil is minted their own. */
  code: string | null;
  price_full_uzs: number;
  price_offer_uzs: number;
  entry_trial_enabled: boolean;
}

export async function offerTerms(): Promise<Terms> {
  const rules = await promoRules();
  const full = (await tierPrices()).basic;
  const price = rules.post_trial_price_uzs;
  return {
    offer_enabled: rules.post_trial_enabled,
    // Rounded down: 9,900 of 359,000 is 97.2% off, and the email says 97%.
    percent: Math.floor(((full - price) * 100) / full),
    code: rules.post_trial_code,
    price_full_uzs: full,
    price_offer_uzs: price,
    entry_trial_enabled: rules.entry_trial_enabled,
  };
}

function siteUrl(): string {
  return settings.frontend_url.replace(/\/+$/, "");
}

/** The email for one pupil. The day is promised only when it is really coming. */
function render(terms: Terms, pupil: { user_id: number; full_name: string | null; email: string; day_due: boolean }) {
  const base = siteUrl();
  const dayComing = terms.entry_trial_enabled && pupil.day_due;
  return renderOfferEmail({
    full_name: pupil.full_name,
    email: pupil.email,
    percent: terms.percent,
    code: terms.code,
    price_full_uzs: terms.price_full_uzs,
    price_offer_uzs: terms.price_offer_uzs,
    free_hours: dayComing ? ENTRY_TRIAL_HOURS : null,
    offer_days: POST_TRIAL_OFFER_DAYS,
    // The videos when the day is coming; otherwise the dashboard, which carries the code.
    cta_url: dayComing ? `${base}/courses` : `${base}/dashboard`,
    site_url: base,
    unsubscribe_url: unsubscribePageUrl(pupil.user_id),
  });
}

export async function offerEmailSummary(): Promise<OfferEmailSummary> {
  const [rows, terms] = await Promise.all([audience(), offerTerms()]);
  const codeId = (await promoRules()).post_trial_code_id;

  let eligibleCount = 0;
  let emailed = 0;
  let paying = 0;
  let offerUsed = 0;
  let unsubscribed = 0;
  let noInbox = 0;
  // Exclusive buckets, in this order, so they add up to pupils_total.
  for (const r of rows) {
    if (r.emailed) emailed += 1;
    else if (r.paying) paying += 1;
    else if (r.offer_used) offerUsed += 1;
    else if (r.unsubscribed) unsubscribed += 1;
    else if (r.no_inbox) noInbox += 1;
    else eligibleCount += 1;
  }

  const [sent] = await rawSql<{ sent_total: string; bought_after: string; last_sent_at: string | null }[]>`
    SELECT COUNT(*) AS sent_total,
           COUNT(*) FILTER (
             WHERE EXISTS (
               SELECT 1 FROM promo_codes p
                WHERE p.owner_user_id = e.user_id
                  AND p.kind = 'discount'
                  AND p.used_at >= e.sent_at
             ) OR ${sharedCodeSpent(codeId, rawSql`e.user_id`, rawSql`e.sent_at`)}
           ) AS bought_after,
           MAX(e.sent_at)::text AS last_sent_at
      FROM offer_emails e
     WHERE e.provider_message_id IS NOT NULL
  `;

  return {
    configured: settings.resend_api_key !== "",
    offer_enabled: terms.offer_enabled,
    percent: terms.percent,
    code: terms.code,
    price_full_uzs: terms.price_full_uzs,
    price_offer_uzs: terms.price_offer_uzs,
    entry_trial_enabled: terms.entry_trial_enabled,
    entry_trial_hours: ENTRY_TRIAL_HOURS,
    pupils_total: rows.length,
    eligible: eligibleCount,
    excluded: { already_emailed: emailed, paying, offer_used: offerUsed, unsubscribed, no_inbox: noInbox },
    sent_total: Number(sent?.sent_total ?? 0),
    bought_after: Number(sent?.bought_after ?? 0),
    last_sent_at: iso(sent?.last_sent_at ?? null),
  };
}

/** The sample the preview and the test send show: the admin's own name, today's real terms. */
export async function sampleOfferEmail(admin: { id: number; full_name: string | null; email: string }) {
  return render(await offerTerms(), { user_id: admin.id, full_name: admin.full_name, email: admin.email, day_due: true });
}

const QUOTA_ERRORS = new Set(["daily_quota_exceeded", "monthly_quota_exceeded"]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function pacer(): () => Promise<void> {
  let last = 0;
  return async () => {
    const wait = last + SEND_SPACING_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
  };
}

type OneOutcome =
  | { kind: "sent" }
  | { kind: "already_emailed" }
  | { kind: "no_longer_eligible" }
  | { kind: "generated_login" }
  | { kind: "not_configured" }
  | { kind: "failed"; outcome: Extract<EmailOutcome, { status: "failed" }> };

/** Claim, send, record - for one pupil. */
async function sendOne(pupil: AudienceRow, terms: Terms, adminId: number, pace: () => Promise<void>): Promise<OneOutcome> {
  const nowIso = new Date().toISOString();

  // 1. Claim. Nothing back means another run has this pupil, or already mailed them.
  const [slot] = await db
    .insert(offer_emails)
    .values({ user_id: pupil.user_id, sent_by_user_id: adminId, sent_at: nowIso })
    .onConflictDoNothing({ target: offer_emails.user_id })
    .returning({ id: offer_emails.id });
  if (!slot) return { kind: "already_emailed" };
  const release = () =>
    db.delete(offer_emails).where(and(eq(offer_emails.id, slot.id), isNull(offer_emails.provider_message_id)));

  // Read again after the claim: a pupil who paid, unsubscribed or was switched off a moment ago
  // is past needing it, and whether the day is still coming decides what the email promises.
  const [still] = await rawSql<{ day_due: boolean }[]>`
    SELECT (u.entry_trial_at IS NULL) AS day_due
      FROM users u
     WHERE u.id = ${pupil.user_id}
       AND u.is_active
       AND NOT EXISTS (SELECT 1 FROM email_unsubscribes x WHERE x.user_id = u.id)
       AND NOT EXISTS (
         SELECT 1 FROM subscriptions s
          WHERE s.user_id = u.id
            AND s.status = 'ACTIVE'
            AND s.plan <> 'FREE'
            AND s.payment_provider IS DISTINCT FROM 'trial'
            AND (s.expires_at IS NULL OR s.expires_at > now())
       )
  `;
  if (!still) {
    await release();
    return { kind: "no_longer_eligible" };
  }

  // 2. Send.
  const email = render(terms, {
    user_id: pupil.user_id,
    full_name: pupil.full_name,
    email: pupil.email,
    day_due: still.day_due,
  });
  await pace();
  const outcome = await deliverEmail(pupil.email, email.subject, email.html, {
    text: email.text,
    idempotencyKey: `offer-email-${pupil.user_id}`,
    headers: listUnsubscribeHeaders(pupil.user_id),
  });

  // 3. Record, or give the pupil back.
  if (outcome.status === "sent") {
    await db
      .update(offer_emails)
      .set({ provider_message_id: (outcome.id ?? "accepted").slice(0, 100) })
      .where(eq(offer_emails.id, slot.id));
    return { kind: "sent" };
  }
  await release();
  if (outcome.status === "skipped") {
    return outcome.reason === "not_configured" ? { kind: "not_configured" } : { kind: "generated_login" };
  }
  return { kind: "failed", outcome };
}

function runStopper(outcome: Extract<EmailOutcome, { status: "failed" }>): TrialReminderSendResponse["stopped"] {
  if (outcome.name === "rate_limit_exceeded") return "rate_limited";
  if (outcome.name !== null && QUOTA_ERRORS.has(outcome.name)) return "quota";
  if (outcome.http_status === 401 || outcome.http_status === 403) return "provider";
  return null;
}

export async function sendOfferChunk(
  adminId: number,
  { limit, after_user_id }: TrialReminderSendRequest,
): Promise<TrialReminderSendResponse> {
  const [rows, terms] = await Promise.all([audience(), offerTerms()]);
  const queue = rows.filter((r) => eligible(r) && r.user_id > after_user_id).sort((a, b) => a.user_id - b.user_id);

  let sent = 0;
  let skipped = 0;
  const failed: TrialReminderFailure[] = [];
  let cursor = after_user_id;
  let stopped: TrialReminderSendResponse["stopped"] = null;
  let stoppedMessage: string | null = null;
  let transportFailures = 0;
  const pace = pacer();

  for (const pupil of queue.slice(0, limit)) {
    const result = await sendOne(pupil, terms, adminId, pace);

    if (result.kind === "sent") {
      transportFailures = 0;
      sent += 1;
      cursor = pupil.user_id;
      continue;
    }
    if (result.kind === "not_configured") {
      stopped = "provider";
      stoppedMessage = "Email sending is not configured on this server";
      break;
    }
    if (result.kind !== "failed") {
      skipped += 1;
      cursor = pupil.user_id;
      continue;
    }

    const { outcome } = result;
    const stop = runStopper(outcome);
    if (stop) {
      stopped = stop;
      stoppedMessage = outcome.message;
      break; // cursor stays before this pupil, so the next call tries them first
    }

    failed.push({ user_id: pupil.user_id, email: pupil.email, reason: outcome.message });
    cursor = pupil.user_id;
    if (outcome.http_status === null || outcome.http_status >= 500) {
      transportFailures += 1;
      if (transportFailures >= MAX_CONSECUTIVE_TRANSPORT_FAILURES) {
        stopped = "provider";
        stoppedMessage = outcome.message;
        break;
      }
    } else {
      transportFailures = 0;
    }
  }

  const remaining = queue.filter((r) => r.user_id > cursor).length;
  return { sent, skipped, failed, next_after_user_id: cursor, remaining, stopped, stopped_message: stoppedMessage };
}

/**
 * The real email to up to OFFER_SEND_TO_LIMIT pupils named by address, to check the whole path
 * on a handful before the rest. Any role, so a staff account can try it; every other rule holds,
 * the once-ever rule above all.
 */
export async function sendOfferTo(adminId: number, emails: string[]): Promise<TrialReminderSendToResult[]> {
  const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, OFFER_SEND_TO_LIMIT);
  if (wanted.length === 0) return [];

  const accounts = await rawSql<{ id: number; email: string; is_active: boolean; emailed_at: string | null }[]>`
    SELECT u.id, u.email, u.is_active,
           (SELECT e.sent_at::text FROM offer_emails e WHERE e.user_id = u.id) AS emailed_at
      FROM users u
     WHERE lower(trim(u.email)) = ANY(${wanted}::text[])
  `;
  const byEmail = new Map(accounts.map((a) => [a.email.trim().toLowerCase(), a]));
  const [rows, terms] = await Promise.all([
    accounts.length > 0 ? audience({ userIds: accounts.map((a) => a.id), anyRole: true }) : Promise.resolve([]),
    offerTerms(),
  ]);
  const rowByUser = new Map(rows.map((r) => [r.user_id, r]));
  const pace = pacer();

  const results: TrialReminderSendToResult[] = [];
  let stoppedBy: string | null = null;
  for (const address of wanted) {
    const account = byEmail.get(address);
    const no = (reason: string): TrialReminderSendToResult => ({
      email: account?.email ?? address,
      user_id: account?.id ?? null,
      status: "not_sent",
      reason,
    });

    if (!account) {
      results.push(no("No account has this email"));
      continue;
    }
    if (stoppedBy) {
      results.push(no(`Not tried: ${stoppedBy}`));
      continue;
    }
    if (account.emailed_at) {
      results.push(no(`Already emailed on ${iso(account.emailed_at)!.slice(0, 10)}. Each pupil gets it once`));
      continue;
    }
    const pupil = rowByUser.get(account.id);
    if (!account.is_active || !pupil) {
      results.push(no("The account is switched off"));
      continue;
    }
    if (pupil.paying) {
      results.push(no("A paid plan is running"));
      continue;
    }
    if (pupil.offer_used) {
      results.push(no("Already spent a personal discount"));
      continue;
    }
    if (pupil.unsubscribed) {
      results.push(no("Unsubscribed from these emails"));
      continue;
    }
    if (pupil.no_inbox) {
      results.push(no("A generated login: there is no inbox behind it"));
      continue;
    }

    const result = await sendOne(pupil, terms, adminId, pace);
    switch (result.kind) {
      case "sent":
        results.push({ email: account.email, user_id: account.id, status: "sent", reason: null });
        break;
      case "already_emailed":
        results.push(no("Already emailed. Each pupil gets it once"));
        break;
      case "no_longer_eligible":
        results.push(no("Paid, unsubscribed, or was switched off, a moment ago"));
        break;
      case "generated_login":
        results.push(no("A generated login: there is no inbox behind it"));
        break;
      case "not_configured":
        stoppedBy = "email sending is not configured on this server";
        results.push(no(stoppedBy));
        break;
      case "failed":
        results.push({ email: account.email, user_id: account.id, status: "failed", reason: result.outcome.message });
        if (runStopper(result.outcome) !== null) stoppedBy = result.outcome.message;
        break;
    }
  }
  return results;
}

/**
 * The free-week reminder: one email to each pupil who sat a mock, was given a free week, and
 * never pressed Activate.
 *
 * Who gets it. A pupil, not a code: someone who sat three mocks holds three codes and is emailed
 * once, about the newest one still switched on and unspent. They must be an active student who
 * has never had a free week (`users.trial_redeemed_at` is the once-per-pupil cap, so a pupil who
 * spent a different code is out), has no paid plan running, and has an inbox - a login the
 * account generator made has none (lib/email.ts). And they must not have been emailed before:
 * this goes to each pupil once, ever, which the unique index on `trial_reminders.user_id` makes a
 * database rule rather than a hope.
 *
 * What it promises. Every emailed code is left claimable until the end of the Tashkent day at
 * least REMINDER_CLAIM_DAYS from now. A code that had lapsed is reopened by exactly that; one with
 * more time left keeps its own later date. The deadline only ever moves later, and only on a code
 * nobody has spent.
 *
 * How it sends. Claim, send, then record:
 *
 *   1. INSERT the pupil's row ON CONFLICT DO NOTHING. No row back means another run has them -
 *      two admins pressing Send at once mail each pupil once between them.
 *   2. Ask Resend, with an Idempotency-Key per pupil and code, so a retry inside Resend's
 *      24-hour window of a send whose answer was lost does not mail them twice.
 *   3. Accepted: store Resend's id and move the deadline, together. Refused: delete the row,
 *      which is what lets a later run try them again.
 *
 * A crash between 1 and 3 leaves a row with no message id, and that pupil is not retried. At most
 * once is the right failure for an unsolicited email: a pupil mailed twice is worse than one not
 * mailed at all.
 *
 * There is no job runner in this codebase, so a run is the admin's screen calling `/send` again
 * and again, a few pupils at a time, with the cursor it was handed. Each request is short, a closed
 * tab stops the run between two pupils, and the cursor is what keeps a run from retrying an address
 * that has just failed.
 */
import { and, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import {
  GENERATED_ACCOUNT_DEFAULT_DOMAIN,
  type TrialReminderFailure,
  type TrialReminderSendRequest,
  type TrialReminderSendResponse,
  type TrialReminderSendToResult,
  type TrialReminderSummary,
} from "@sat/contracts";
import type { EmailOutcome } from "../../lib/email";
import { settings } from "../../config";
import { db, schema, sql as rawSql } from "../../db/client";
import { deliverEmail } from "../../lib/email";
import { iso } from "../../lib/serialize";
import { endOfTashkentDay, renderTrialReminderEmail } from "../../lib/trialReminderEmail";
import { listUnsubscribeHeaders, unsubscribePageUrl } from "../../lib/unsubscribe";
import { TRIAL_DURATION_DAYS } from "../attempts/service";

const { promo_codes, trial_reminders } = schema;

const DAY_MS = 86_400_000;

/** Days an emailed code stays claimable, at the least, counted from the send. */
export const REMINDER_CLAIM_DAYS = 7;

/**
 * The floor between two sends. Resend allows ten requests a second per team and every other
 * email the API sends (resets, score reports) shares that allowance, so a run keeps well under it.
 */
const SEND_SPACING_MS = 150;

/** A run gives up on the provider after this many failures in a row with no answer at all. */
const MAX_CONSECUTIVE_TRANSPORT_FAILURES = 3;

/** One pupil with an unclaimed free week, as the audience query reads them. */
interface AudienceRow {
  user_id: number;
  promo_code_id: number;
  code: string;
  attempt_id: number | null;
  expires_at: string | null;
  duration_days: number | null;
  email: string;
  full_name: string | null;
  reminded: boolean;
  paying: boolean;
  /** Asked for no more bulk email (lib/unsubscribe.ts). */
  unsubscribed: boolean;
  no_inbox: boolean;
}

/**
 * Every pupil who holds an unclaimed free-week code and never had a free week, each with their
 * newest such code and the four facts that can still rule them out.
 *
 * `no_inbox` is isGeneratedLogin() in SQL, so the screen's counts and the sender agree: the
 * generator's default domain whole, and on any other domain only the addresses a batch listed.
 * The sender still goes through deliverEmail, whose own check is the one that guards a takeover.
 */
function audience(only: { userIds?: number[]; anyRole?: boolean } = {}) {
  return rawSql<AudienceRow[]>`
    WITH latest AS (
      SELECT DISTINCT ON (p.owner_user_id)
             p.id, p.owner_user_id, p.code, p.attempt_id, p.expires_at, p.duration_days
        FROM promo_codes p
       WHERE p.kind = 'trial'
         AND p.owner_user_id IS NOT NULL
         AND p.used_at IS NULL
         AND p.used_by_user_id IS NULL
         AND p.is_active
       ORDER BY p.owner_user_id, p.created_at DESC, p.id DESC
    )
    SELECT l.owner_user_id AS user_id,
           l.id AS promo_code_id,
           l.code,
           l.attempt_id,
           l.expires_at::text AS expires_at,
           l.duration_days,
           u.email,
           u.full_name,
           EXISTS (SELECT 1 FROM trial_reminders r WHERE r.user_id = u.id) AS reminded,
           EXISTS (
             SELECT 1 FROM subscriptions s
              WHERE s.user_id = u.id
                AND s.status = 'ACTIVE'
                AND s.plan <> 'FREE'
                AND (s.expires_at IS NULL OR s.expires_at > now())
           ) AS paying,
           EXISTS (SELECT 1 FROM email_unsubscribes x WHERE x.user_id = u.id) AS unsubscribed,
           (
             substring(lower(trim(u.email)) FROM '@([^@]*)$') = ${GENERATED_ACCOUNT_DEFAULT_DOMAIN}
             OR EXISTS (
               SELECT 1 FROM generated_account_batches b
                WHERE b.domain = substring(lower(trim(u.email)) FROM '@([^@]*)$')
                  AND b.emails @> jsonb_build_array(lower(trim(u.email)))
             )
           ) AS no_inbox
      FROM latest l
      JOIN users u ON u.id = l.owner_user_id
     WHERE u.is_active
       AND u.trial_redeemed_at IS NULL
       ${only.anyRole ? rawSql`` : rawSql`AND u.role = 'STUDENT'`}
       ${only.userIds ? rawSql`AND u.id = ANY(${only.userIds}::int[])` : rawSql``}
  `;
}

const eligible = (r: AudienceRow) => !r.reminded && !r.paying && !r.unsubscribed && !r.no_inbox;

/** The code's deadline once this send has gone: later of its own and the reminder's, at day end. */
export function claimUntilFor(expiresAt: string | null, now: Date): string | null {
  const current = iso(expiresAt);
  if (current === null) return null;
  const floor = now.getTime() + REMINDER_CLAIM_DAYS * DAY_MS;
  return endOfTashkentDay(new Date(Math.max(Date.parse(current), floor))).toISOString();
}

/** Where the button goes. The result page carries the code and its Activate button. */
function ctaFor(attemptId: number | null): string {
  const base = settings.frontend_url.replace(/\/+$/, "");
  return attemptId !== null ? `${base}/results/${attemptId}` : `${base}/dashboard`;
}

export async function reminderSummary(): Promise<TrialReminderSummary> {
  const rows = await audience();
  const nowMs = Date.now();

  let eligibleCount = 0;
  let lapsed = 0;
  let alreadyEmailed = 0;
  let paying = 0;
  let unsubscribed = 0;
  let noInbox = 0;
  // The buckets are exclusive, in this order, so they add up to pupils_total.
  for (const r of rows) {
    if (r.reminded) alreadyEmailed += 1;
    else if (r.paying) paying += 1;
    else if (r.unsubscribed) unsubscribed += 1;
    else if (r.no_inbox) noInbox += 1;
    else {
      eligibleCount += 1;
      if (r.expires_at !== null && Date.parse(iso(r.expires_at)!) <= nowMs) lapsed += 1;
    }
  }

  const [sent] = await rawSql<{ sent_total: string; activated_after: string; last_sent_at: string | null }[]>`
    SELECT COUNT(*) AS sent_total,
           COUNT(*) FILTER (WHERE u.trial_redeemed_at >= r.sent_at) AS activated_after,
           MAX(r.sent_at)::text AS last_sent_at
      FROM trial_reminders r
      LEFT JOIN users u ON u.id = r.user_id
     WHERE r.provider_message_id IS NOT NULL
  `;

  return {
    configured: settings.resend_api_key !== "",
    pupils_total: rows.length,
    eligible: eligibleCount,
    lapsed,
    excluded: { already_emailed: alreadyEmailed, paying, unsubscribed, no_inbox: noInbox },
    claim_days: REMINDER_CLAIM_DAYS,
    sent_total: Number(sent?.sent_total ?? 0),
    activated_after: Number(sent?.activated_after ?? 0),
    last_sent_at: iso(sent?.last_sent_at ?? null),
  };
}

/** The sample the preview and the test send show: real wording, a made-up code. */
export function sampleReminder(
  admin: { id: number; full_name: string | null; email: string },
  reopened: boolean,
  now: Date,
) {
  const base = settings.frontend_url.replace(/\/+$/, "");
  return renderTrialReminderEmail(
    {
      full_name: admin.full_name,
      email: admin.email,
      code: `TRIAL-${TRIAL_DURATION_DAYS}D-K7M2QX`,
      days: TRIAL_DURATION_DAYS,
      claim_until: claimUntilFor(now.toISOString(), now),
      reopened,
      cta_url: `${base}/dashboard`,
      site_url: base,
      unsubscribe_url: unsubscribePageUrl(admin.id),
    },
    now,
  );
}

/** Resend's error names that mean "nothing more will go out today", whoever it is addressed to. */
const QUOTA_ERRORS = new Set(["daily_quota_exceeded", "monthly_quota_exceeded"]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Keeps successive sends at least SEND_SPACING_MS apart. One per run. */
function pacer(): () => Promise<void> {
  let last = 0;
  return async () => {
    const wait = last + SEND_SPACING_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
  };
}

/** What became of one pupil. `sent` is the only outcome that leaves a row behind. */
type OneOutcome =
  | { kind: "sent" }
  | { kind: "already_emailed" }
  | { kind: "no_longer_eligible" }
  | { kind: "generated_login" }
  | { kind: "not_configured" }
  | { kind: "failed"; outcome: Extract<EmailOutcome, { status: "failed" }> };

/**
 * Claim, send, record - for one pupil (see the top of this file). `pace` runs just before the
 * provider is called, so a run can keep its spacing without this function knowing about runs.
 */
async function sendOne(pupil: AudienceRow, adminId: number, pace: () => Promise<void>): Promise<OneOutcome> {
  const now = new Date();
  const nowIso = now.toISOString();
  const claimUntil = claimUntilFor(pupil.expires_at, now);

  // 1. Claim. Nothing back means another run has this pupil, or already mailed them.
  const [slot] = await db
    .insert(trial_reminders)
    .values({
      user_id: pupil.user_id,
      promo_code_id: pupil.promo_code_id,
      sent_by_user_id: adminId,
      previous_expires_at: pupil.expires_at,
      claim_until: claimUntil,
      sent_at: nowIso,
    })
    .onConflictDoNothing({ target: trial_reminders.user_id })
    .returning({ id: trial_reminders.id });
  if (!slot) return { kind: "already_emailed" };
  const release = () =>
    db
      .delete(trial_reminders)
      .where(and(eq(trial_reminders.id, slot.id), isNull(trial_reminders.provider_message_id)));

  // The pupil was read before the claim. One who activated a code since, unsubscribed, or whose
  // code an admin switched off, is past needing the email.
  const [still] = await rawSql<{ ok: number }[]>`
    SELECT 1 AS ok
      FROM users u
      JOIN promo_codes p ON p.id = ${pupil.promo_code_id}
     WHERE u.id = ${pupil.user_id}
       AND u.trial_redeemed_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM email_unsubscribes x WHERE x.user_id = u.id)
       AND p.used_at IS NULL
       AND p.is_active
  `;
  if (!still) {
    await release();
    return { kind: "no_longer_eligible" };
  }

  // 2. Send.
  const reopened = pupil.expires_at !== null && Date.parse(iso(pupil.expires_at)!) <= now.getTime();
  const email = renderTrialReminderEmail(
    {
      full_name: pupil.full_name,
      email: pupil.email,
      code: pupil.code,
      days: pupil.duration_days ?? TRIAL_DURATION_DAYS,
      claim_until: claimUntil,
      reopened,
      cta_url: ctaFor(pupil.attempt_id),
      site_url: settings.frontend_url.replace(/\/+$/, ""),
      unsubscribe_url: unsubscribePageUrl(pupil.user_id),
    },
    now,
  );
  await pace();
  const outcome = await deliverEmail(pupil.email, email.subject, email.html, {
    text: email.text,
    idempotencyKey: `trial-reminder-${pupil.user_id}-${pupil.promo_code_id}`,
    headers: listUnsubscribeHeaders(pupil.user_id),
  });

  // 3. Record, or give the pupil back.
  if (outcome.status === "sent") {
    await db.transaction(async (tx) => {
      await tx
        .update(trial_reminders)
        .set({ provider_message_id: (outcome.id ?? "accepted").slice(0, 100) })
        .where(eq(trial_reminders.id, slot.id));
      // Later only, and only on a code nobody has spent - the pupil may have activated it in the
      // second this took, and a spent code's deadline means nothing worth rewriting.
      if (claimUntil !== null) {
        await tx
          .update(promo_codes)
          .set({ expires_at: claimUntil, updated_at: nowIso })
          .where(
            and(
              eq(promo_codes.id, pupil.promo_code_id),
              isNull(promo_codes.used_at),
              isNotNull(promo_codes.expires_at),
              lt(promo_codes.expires_at, claimUntil),
            ),
          );
      }
    });
    return { kind: "sent" };
  }

  await release();
  if (outcome.status === "skipped") {
    return outcome.reason === "not_configured" ? { kind: "not_configured" } : { kind: "generated_login" };
  }
  return { kind: "failed", outcome };
}

/** Why the provider's refusal ends a run rather than just this pupil, or null if it does not. */
function runStopper(outcome: Extract<EmailOutcome, { status: "failed" }>): TrialReminderSendResponse["stopped"] {
  if (outcome.name === "rate_limit_exceeded") return "rate_limited";
  if (outcome.name !== null && QUOTA_ERRORS.has(outcome.name)) return "quota";
  // The account, not the address: a bad key, an unverified sender domain, a suspended team.
  if (outcome.http_status === 401 || outcome.http_status === 403) return "provider";
  return null;
}

export async function sendReminderChunk(
  adminId: number,
  { limit, after_user_id }: TrialReminderSendRequest,
): Promise<TrialReminderSendResponse> {
  const queue = (await audience())
    .filter((r) => eligible(r) && r.user_id > after_user_id)
    .sort((a, b) => a.user_id - b.user_id);

  let sent = 0;
  let skipped = 0;
  const failed: TrialReminderFailure[] = [];
  let cursor = after_user_id;
  let stopped: TrialReminderSendResponse["stopped"] = null;
  let stoppedMessage: string | null = null;
  let transportFailures = 0;
  const pace = pacer();

  for (const pupil of queue.slice(0, limit)) {
    const result = await sendOne(pupil, adminId, pace);

    if (result.kind === "sent") {
      transportFailures = 0;
      sent += 1;
      cursor = pupil.user_id;
      continue;
    }
    if (result.kind === "not_configured") {
      // The route checks this before it calls in; reaching here means the key went away mid-run.
      stopped = "provider";
      stoppedMessage = "Email sending is not configured on this server";
      break;
    }
    if (result.kind !== "failed") {
      // Claimed by another run, no longer eligible, or a generated login the query let through.
      skipped += 1;
      cursor = pupil.user_id;
      continue;
    }

    // Refused or unanswered. Which kind decides whether the run carries on.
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
  return {
    sent,
    skipped,
    failed,
    next_after_user_id: cursor,
    remaining,
    stopped,
    stopped_message: stoppedMessage,
  };
}

/** How many addresses one "send to these pupils" may name. It is for checking, not for sending. */
export const SEND_TO_LIMIT = 20;

/**
 * The real email to the pupils an admin names by address, so the whole path - their own code,
 * their own link, the reopened deadline, Activate - can be checked on a handful before the rest.
 *
 * The same rules as the big send, with one exception: any role is allowed, so an admin can try
 * it on a staff account that sat a mock as a tester. Everything else holds, the once-ever rule
 * above all: a pupil emailed here is never emailed by the big send, and a pupil the big send
 * already reached is refused here. Each address answers for itself, in the order given.
 */
export async function sendReminderTo(adminId: number, emails: string[]): Promise<TrialReminderSendToResult[]> {
  const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, SEND_TO_LIMIT);
  if (wanted.length === 0) return [];

  const accounts = await rawSql<
    { id: number; email: string; is_active: boolean; trial_redeemed_at: string | null; reminded_at: string | null }[]
  >`
    SELECT u.id, u.email, u.is_active, u.trial_redeemed_at::text AS trial_redeemed_at,
           (SELECT r.sent_at::text FROM trial_reminders r WHERE r.user_id = u.id) AS reminded_at
      FROM users u
     WHERE lower(trim(u.email)) = ANY(${wanted}::text[])
  `;
  const byEmail = new Map(accounts.map((a) => [a.email.trim().toLowerCase(), a]));
  const rows = accounts.length > 0 ? await audience({ userIds: accounts.map((a) => a.id), anyRole: true }) : [];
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
    if (account.reminded_at) {
      results.push(no(`Already emailed on ${iso(account.reminded_at)!.slice(0, 10)}. Each pupil gets it once`));
      continue;
    }
    if (!account.is_active) {
      results.push(no("The account is switched off"));
      continue;
    }
    if (account.trial_redeemed_at) {
      results.push(no("Already had their free week"));
      continue;
    }
    const pupil = rowByUser.get(account.id);
    if (!pupil) {
      results.push(no("Has no unclaimed free-week code"));
      continue;
    }
    if (pupil.paying) {
      results.push(no("A paid plan is running"));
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

    const result = await sendOne(pupil, adminId, pace);
    switch (result.kind) {
      case "sent":
        results.push({ email: account.email, user_id: account.id, status: "sent", reason: null });
        break;
      case "already_emailed":
        results.push(no("Already emailed. Each pupil gets it once"));
        break;
      case "no_longer_eligible":
        results.push(no("Activated their code, unsubscribed, or the code was switched off, a moment ago"));
        break;
      case "generated_login":
        results.push(no("A generated login: there is no inbox behind it"));
        break;
      case "not_configured":
        stoppedBy = "email sending is not configured on this server";
        results.push(no(stoppedBy));
        break;
      case "failed": {
        results.push({ email: account.email, user_id: account.id, status: "failed", reason: result.outcome.message });
        if (runStopper(result.outcome) !== null) stoppedBy = result.outcome.message;
        break;
      }
    }
  }
  return results;
}

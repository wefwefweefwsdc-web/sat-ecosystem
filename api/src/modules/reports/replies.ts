/**
 * Staff answers to a report, for the pupil who filed it.
 *
 * An answer has no table of its own: it is a row in `notifications` owned by the reporter, with
 * `notification_type = 'report_reply'`, `related_type = 'report'` and `related_id` = the report.
 * So it shows wherever that user's notifications already show (the app's list, the site's bell),
 * and "seen" is the notification's own `is_read`, set by the routes that already exist.
 *
 * The admin page and the staff bot both answer through `replyToReport`, so the two can never
 * write different rows.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { AdminReportReply, MyReportReply } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { pyIsoformat } from "../../lib/serialize";

const { notifications, user_reports, users } = schema;

export const REPLY_TYPE = "report_reply";

/** `varchar(n)` counts characters, which in Postgres means code points. */
const codePoints = (text: string, max: number) => [...text].slice(0, max).join("");

export interface SavedReply {
  id: number;
  report_id: number;
  user_id: number;
  reporter: string | null;
  created_at: string;
}

/**
 * Save one answer to report `reportId`; null when there is no such report. `resolve` also marks
 * the report solved, in the same transaction, so a failed insert never leaves it "solved".
 */
export async function replyToReport(reportId: number, text: string, opts: { resolve?: boolean } = {}): Promise<SavedReply | null> {
  return db.transaction(async (tx) => {
    const [report] = await tx
      .select({ id: user_reports.id, user_id: user_reports.user_id, subject: user_reports.subject, reporter: users.full_name })
      .from(user_reports)
      .leftJoin(users, eq(users.id, user_reports.user_id))
      .where(eq(user_reports.id, reportId))
      .limit(1);
    if (!report) return null;

    const now = new Date().toISOString();
    const [row] = await tx
      .insert(notifications)
      .values({
        user_id: report.user_id,
        title: codePoints(`Re: ${report.subject}`, 255),
        message: text,
        notification_type: REPLY_TYPE,
        action_url: null,
        related_type: "report",
        related_id: report.id,
        // No server default on this column: the value has to travel with the INSERT.
        is_read: false,
        created_at: now,
        updated_at: now,
      })
      .returning({ id: notifications.id, created_at: notifications.created_at });

    if (opts.resolve) {
      await tx.update(user_reports).set({ status: "resolved", updated_at: sql`now()` }).where(eq(user_reports.id, report.id));
    }
    return { id: row!.id, report_id: report.id, user_id: report.user_id, reporter: report.reporter, created_at: pyIsoformat(row!.created_at) };
  });
}

/**
 * The answers to a set of reports, oldest first, keyed by report. Filtering on the reporters'
 * ids as well lets Postgres use the notifications user_id index instead of reading the table.
 */
export async function repliesByReport(reports: { id: number; user_id: number }[]): Promise<Map<number, AdminReportReply[]>> {
  const out = new Map<number, AdminReportReply[]>();
  if (!reports.length) return out;
  const rows = await db
    .select({
      id: notifications.id,
      report_id: notifications.related_id,
      user_id: notifications.user_id,
      message: notifications.message,
      created_at: notifications.created_at,
      is_read: notifications.is_read,
    })
    .from(notifications)
    .where(
      and(
        inArray(notifications.user_id, [...new Set(reports.map((r) => r.user_id))]),
        eq(notifications.notification_type, REPLY_TYPE),
        eq(notifications.related_type, "report"),
        inArray(notifications.related_id, reports.map((r) => r.id)),
      ),
    )
    .orderBy(asc(notifications.created_at), asc(notifications.id));

  const owner = new Map(reports.map((r) => [r.id, r.user_id]));
  for (const r of rows) {
    // An answer belongs to the report's own reporter; anything else is not this report's.
    if (r.report_id === null || owner.get(r.report_id) !== r.user_id) continue;
    const list = out.get(r.report_id) ?? [];
    list.push({ id: r.id, message: r.message, created_at: pyIsoformat(r.created_at), is_read: r.is_read });
    out.set(r.report_id, list);
  }
  return out;
}

/** The user's own answers, newest first, each with the report it answers. */
export async function repliesFor(userId: number, unreadOnly: boolean): Promise<MyReportReply[]> {
  const rows = await db
    .select({
      id: notifications.id,
      report_id: user_reports.id,
      subject: user_reports.subject,
      report_message: user_reports.message,
      message: notifications.message,
      is_read: notifications.is_read,
      created_at: notifications.created_at,
    })
    .from(notifications)
    // Joined on the owner too: an answer only ever shows to the person who filed the report.
    .innerJoin(user_reports, and(eq(user_reports.id, notifications.related_id), eq(user_reports.user_id, notifications.user_id)))
    .where(
      and(
        eq(notifications.user_id, userId),
        eq(notifications.notification_type, REPLY_TYPE),
        eq(notifications.related_type, "report"),
        unreadOnly ? eq(notifications.is_read, false) : undefined,
      ),
    )
    .orderBy(desc(notifications.created_at), desc(notifications.id))
    .limit(20);

  return rows.map((r) => ({
    id: r.id,
    report_id: r.report_id,
    subject: r.subject,
    report_message: codePoints(r.report_message, 300),
    message: r.message,
    is_read: r.is_read,
    created_at: pyIsoformat(r.created_at),
  }));
}

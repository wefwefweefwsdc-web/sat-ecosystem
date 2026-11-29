import { z } from "zod";
import { ApiError, notFound } from "../../lib/errors";
import { notifyReport } from "./telegram";
import { repliesByReport, repliesFor, replyToReport } from "./replies";
/** Authenticated support reports, private page snapshots, admin status workflow, and orders-bot notifications. */
import { Hono } from "hono";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { CreateReportPayload, MyReportRepliesQuery, ReportReplyPayload, type ReportOut } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { pyIsoformat } from "../../lib/serialize";
import { pathInt, validate } from "../../lib/validation";
import { activeUser, adminUser, getUser, type AuthEnv } from "../../middleware/auth";

const { notifications, user_reports, users } = schema;

export const reportsRoutes = new Hono<AuthEnv>();

/** Python's `s[:300]` slices code points; JavaScript's `slice` slices UTF-16 units. */
const first300 = (text: string) => [...text].slice(0, 300).join("");

/**
 * POST /reports — file a report and notify every active admin.
 *
 * Any authenticated active account may call it: student, teacher, admin and head counselor
 * alike. There is no role check, no dedupe and no throttle beyond the global rate limiter.
 */
reportsRoutes.post("/reports", activeUser, validate("json", CreateReportPayload), async (c) => {
  const me = getUser(c);
  const { subject, message, screenshot, page_path } = c.req.valid("json");
  let reportId = 0;

  // One `await db.commit()` covers the raw INSERT and every Notification the loop added, so a
  // failure anywhere — the title overflow above, say — leaves the report itself unwritten too.
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"report:" + me.id}))`);
    const [recent] = await tx.execute(sql`SELECT count(*)::int AS count FROM user_reports WHERE user_id = ${me.id} AND created_at > now() - interval '1 minute'`);
    if (Number(recent?.count) >= 3) throw new ApiError(429, "Please wait a minute before submitting another report");
    const [created] = await tx.insert(user_reports).values({ user_id: me.id, subject, message, screenshot, page_path }).returning({ id: user_reports.id });
    reportId = created!.id;

    const admins = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, "ADMIN"), eq(users.is_active, true)))
      .orderBy(asc(users.id));

    // `or` in Python, so an empty full_name falls through to the email just like a null one.
    const sender = me.full_name || me.email;
    const now = new Date().toISOString();
    if (admins.length) {
      await tx.insert(notifications).values(
        admins.map((admin) => ({
          user_id: admin.id,
          title: `Help: ${subject}`.slice(0, 255),
          message: `${sender}: ${first300(message)}`,
          notification_type: "report",
          action_url: "/admin/reports",
          // `default=False` on the model is a Python-side default, so the column has no server
          // default and the value has to travel with the INSERT.
          is_read: false,
          created_at: now,
          updated_at: now,
        })),
      );
    }
  }).catch((error: unknown) => {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "Report could not be saved. Please try again.");
  });

  // The report is saved; the Telegram card (a photo upload, when there is a screenshot) goes
  // out after the answer, so the pupil's page never waits on Telegram.
  void notifyReport({
    id: reportId,
    subject,
    message,
    path: page_path,
    screenshot,
    reporter: me.full_name || `User #${me.id}`,
    role: me.role,
  }).catch(() => {});
  return c.json({ message: "Report submitted", id: reportId }, 201);
});

/**
 * GET /admin/reports — the newest 200 reports with their reporter attached.
 *
 * No pagination, no status filter, no query parameters at all: the admin page fetches the lot
 * and splits open from resolved client-side, which is why report 201 and beyond are
 * unreachable through the API forever. The JOIN is an inner one, so a report whose user row
 * is gone is invisible — the FK cascades, so in practice that cannot happen.
 */
reportsRoutes.get("/admin/reports", adminUser, async (c) => {
  const rows = await db
    .select({
      id: user_reports.id,
      user_id: user_reports.user_id,
      subject: user_reports.subject,
      message: user_reports.message,
      status: user_reports.status,
      has_screenshot: sql<boolean>`${user_reports.screenshot} IS NOT NULL`,
      page_path: user_reports.page_path,
      created_at: user_reports.created_at,
      full_name: users.full_name,
      email: users.email,
    })
    .from(user_reports)
    .innerJoin(users, eq(users.id, user_reports.user_id))
    .orderBy(desc(user_reports.created_at), desc(user_reports.id))
    .limit(200);

  const replies = await repliesByReport(rows);
  const body: ReportOut[] = rows.map((r) => ({
    id: r.id,
    subject: r.subject,
    message: r.message,
    status: r.status,
    has_screenshot: r.has_screenshot,
    page_path: r.page_path,
    created_at: pyIsoformat(r.created_at),
    full_name: r.full_name,
    email: r.email,
    replies: replies.get(r.id) ?? [],
  }));
  return c.json(body, 200, { "cache-control": "private, no-store" });
});

/**
 * PATCH /admin/reports/:report_id/resolve — mark a report resolved.
 *
 * One-way and idempotent: there is no reopen endpoint, resolving twice succeeds twice, and
 * `updated_at` takes the database's `NOW()` rather than the app clock, so it is the
 * transaction timestamp. Nothing is written back to the student who filed the report.
 */
reportsRoutes.patch("/admin/reports/:report_id/resolve", adminUser, async (c) => {
  const reportId = pathInt(c, "report_id");

  await db
    .update(user_reports)
    .set({ status: "resolved", updated_at: sql`NOW()` })
    .where(eq(user_reports.id, reportId));

  return c.json({ message: "Resolved" });
});

reportsRoutes.patch("/admin/reports/:report_id/status", adminUser,
  validate("json", z.object({ status: z.enum(["open", "in_process", "resolved", "rejected"]) })), async (c) => {
    const rows = await db.update(user_reports).set({ status: c.req.valid("json").status, updated_at: sql`now()` })
      .where(eq(user_reports.id, pathInt(c, "report_id"))).returning({ id: user_reports.id });
    if (!rows.length) throw notFound("Report not found");
    return c.json({ ok: true });
  });

reportsRoutes.get("/admin/reports/:report_id/screenshot", adminUser, async c => {
  const [report] = await db.select({ screenshot: user_reports.screenshot }).from(user_reports).where(eq(user_reports.id, pathInt(c, "report_id"))).limit(1);
  if (!report?.screenshot) throw notFound("Screenshot not found");
  return c.json(report, 200, { "cache-control": "private, no-store" });
});

/**
 * GET /reports/replies — the signed-in user's own answers from staff, newest first (20 at most).
 * The site's popup asks for the unread ones at sign-in; "Got it" is the ordinary
 * `POST /analytics/notifications/:id/read`, since an answer is a notification.
 */
reportsRoutes.get("/reports/replies", activeUser, validate("query", MyReportRepliesQuery), async (c) => {
  const replies = await repliesFor(getUser(c).id, c.req.valid("query").unread_only);
  return c.json({ replies }, 200, { "cache-control": "private, no-store" });
});

/**
 * POST /admin/reports/:report_id/reply — answer the pupil who filed the report. They see it in a
 * popup the next time they open the site, and in their notifications on the site and in the app.
 */
reportsRoutes.post("/admin/reports/:report_id/reply", adminUser, validate("json", ReportReplyPayload), async (c) => {
  const { message, resolve } = c.req.valid("json");
  const saved = await replyToReport(pathInt(c, "report_id"), message, { resolve });
  if (!saved) throw notFound("Report not found");
  return c.json({ id: saved.id, report_id: saved.report_id, created_at: saved.created_at }, 201);
});

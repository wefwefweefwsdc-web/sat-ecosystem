/**
 * Staff answers to a bug report: the admin (or the staff bot) writes one, and it reaches only the
 * pupil who filed the report, as a notification the site's popup and bell and the app's list read.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { promptReportId } from "../src/modules/reports/telegram";
import { authHeaders, cleanup, createUser, get, post, testAdmin, testStudent, tokenFor, type DbUser } from "./helpers";

async function fileReport(user: DbUser, subject = "Question 7 has no picture", message = "The graph is missing on question 7.") {
  const [row] = await db
    .insert(schema.user_reports)
    .values({ user_id: user.id, subject, message, page_path: "/dashboard" })
    .returning({ id: schema.user_reports.id });
  return row!.id;
}

let student: DbUser;
let admin: DbUser;
let S: Record<string, string>;
let A: Record<string, string>;

beforeEach(async () => {
  await cleanup();
  student = await testStudent();
  admin = await testAdmin();
  S = authHeaders(await tokenFor(student));
  A = authHeaders(await tokenFor(admin));
});

afterAll(cleanup);

describe("POST /admin/reports/:id/reply", () => {
  test("the pupil gets the answer, in /reports/replies and in their notifications", async () => {
    const reportId = await fileReport(student);
    const res = await post(`/admin/reports/${reportId}/reply`, { headers: A, json: { message: "  Fixed, thanks! Reload the page.  " } });
    expect(res.status).toBe(201);
    const saved = await res.json();
    expect(saved.report_id).toBe(reportId);
    expect(typeof saved.id).toBe("number");

    const mine = await (await get("/reports/replies", { headers: S })).json();
    expect(mine.replies).toHaveLength(1);
    expect(mine.replies[0]).toMatchObject({
      id: saved.id,
      report_id: reportId,
      subject: "Question 7 has no picture",
      report_message: "The graph is missing on question 7.",
      message: "Fixed, thanks! Reload the page.",
      is_read: false,
    });

    const list = await (await get("/analytics/notifications", { headers: S })).json();
    const n = list.notifications.find((x: { id: number }) => x.id === saved.id);
    expect(n).toMatchObject({ title: "Re: Question 7 has no picture", type: "report_reply", is_read: false });
    expect(list.unread_count).toBeGreaterThanOrEqual(1);
  });

  test("resolve marks the report solved; without it the status is left alone", async () => {
    const a = await fileReport(student);
    const b = await fileReport(student, "Another one");
    expect((await post(`/admin/reports/${a}/reply`, { headers: A, json: { message: "Done", resolve: true } })).status).toBe(201);
    expect((await post(`/admin/reports/${b}/reply`, { headers: A, json: { message: "Looking into it" } })).status).toBe(201);
    const status = async (id: number) =>
      (await db.select({ s: schema.user_reports.status }).from(schema.user_reports).where(eq(schema.user_reports.id, id)))[0]!.s;
    expect(await status(a)).toBe("resolved");
    expect(await status(b)).toBe("open");
  });

  test("reading it through the notifications route takes it out of unread_only", async () => {
    const reportId = await fileReport(student);
    const saved = await (await post(`/admin/reports/${reportId}/reply`, { headers: A, json: { message: "Fixed" } })).json();
    expect((await (await get("/reports/replies?unread_only=true", { headers: S })).json()).replies).toHaveLength(1);

    expect((await post(`/analytics/notifications/${saved.id}/read`, { headers: S })).status).toBe(200);

    expect((await (await get("/reports/replies?unread_only=true", { headers: S })).json()).replies).toHaveLength(0);
    const all = (await (await get("/reports/replies", { headers: S })).json()).replies;
    expect(all).toHaveLength(1);
    expect(all[0].is_read).toBe(true);
  });

  test("newest first, and each answer names its own report", async () => {
    const a = await fileReport(student, "First");
    const b = await fileReport(student, "Second");
    await post(`/admin/reports/${a}/reply`, { headers: A, json: { message: "one" } });
    await post(`/admin/reports/${b}/reply`, { headers: A, json: { message: "two" } });
    const replies = (await (await get("/reports/replies", { headers: S })).json()).replies;
    expect(replies.map((r: { subject: string; message: string }) => [r.subject, r.message])).toEqual([
      ["Second", "two"],
      ["First", "one"],
    ]);
  });

  test("another pupil sees none of it", async () => {
    const other = await createUser({ email: "other@test.com", full_name: "Other" });
    const reportId = await fileReport(student);
    await post(`/admin/reports/${reportId}/reply`, { headers: A, json: { message: "Fixed" } });
    const theirs = authHeaders(await tokenFor(other));
    expect((await (await get("/reports/replies", { headers: theirs })).json()).replies).toHaveLength(0);
    const list = await (await get("/analytics/notifications", { headers: theirs })).json();
    expect(list.notifications.some((n: { type: string }) => n.type === "report_reply")).toBe(false);
  });

  test("an unknown report is 404, a pupil is 403, an empty or oversized answer is 422", async () => {
    const reportId = await fileReport(student);
    expect((await post(`/admin/reports/999999999/reply`, { headers: A, json: { message: "Hi" } })).status).toBe(404);
    expect((await post(`/admin/reports/${reportId}/reply`, { headers: S, json: { message: "Hi" } })).status).toBe(403);
    expect((await post(`/admin/reports/${reportId}/reply`, { json: { message: "Hi" } })).status).toBe(401);
    expect((await post(`/admin/reports/${reportId}/reply`, { headers: A, json: { message: "   " } })).status).toBe(422);
    expect((await post(`/admin/reports/${reportId}/reply`, { headers: A, json: { message: "x".repeat(2001) } })).status).toBe(422);
    expect((await (await get("/reports/replies", { headers: S })).json()).replies).toHaveLength(0);
  });

  test("a very long subject still fits the notification title", async () => {
    const reportId = await fileReport(student, "ё".repeat(255));
    expect((await post(`/admin/reports/${reportId}/reply`, { headers: A, json: { message: "ok" } })).status).toBe(201);
    const list = await (await get("/analytics/notifications", { headers: S })).json();
    expect([...list.notifications[0].title].length).toBe(255);
  });
});

describe("GET /admin/reports", () => {
  test("each report carries its answers, oldest first, with whether the pupil has seen them", async () => {
    const reportId = await fileReport(student);
    const untouched = await fileReport(student, "No answer yet");
    const first = await (await post(`/admin/reports/${reportId}/reply`, { headers: A, json: { message: "one" } })).json();
    await post(`/admin/reports/${reportId}/reply`, { headers: A, json: { message: "two" } });
    await post(`/analytics/notifications/${first.id}/read`, { headers: S });

    const reports = await (await get("/admin/reports", { headers: A })).json();
    const mine = reports.find((r: { id: number }) => r.id === reportId);
    expect(mine.replies.map((x: { message: string; is_read: boolean }) => [x.message, x.is_read])).toEqual([
      ["one", true],
      ["two", false],
    ]);
    expect(mine).not.toHaveProperty("user_id");
    expect(reports.find((r: { id: number }) => r.id === untouched).replies).toEqual([]);
  });
});

describe("promptReportId", () => {
  test("reads the report id off the bot's own prompt", () => {
    expect(promptReportId("💬 Answer to report #42\nReply to this message.")).toBe(42);
    expect(promptReportId("💬 Answer to report #7")).toBe(7);
  });

  test("anything else is not a prompt", () => {
    expect(promptReportId("Answer to report #42")).toBeNull();
    expect(promptReportId("🐞 Report #42")).toBeNull();
    expect(promptReportId("💬 Answer to report #")).toBeNull();
    expect(promptReportId(undefined)).toBeNull();
    expect(promptReportId(42)).toBeNull();
  });
});

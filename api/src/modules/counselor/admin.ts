/**
 * The admin's view over the head counselors — `/admin/counselors/*`.
 *
 * New ground: there was no such page in the Python back office, so nothing here is a port.
 * What it must not be is a second implementation. Every class and roster read goes through
 * `stats.ts`, the same module the counselors' own portal uses, so the numbers an admin sees
 * are the numbers the counselor sees, down to the rounding.
 *
 * `ownedClass(classId, counselorId)` does the access check for free: asking for a class under
 * the wrong counselor is the same "Class not found" a rival counselor would get, so the URL
 * cannot be walked from one counselor's classes into another's.
 */
import { Hono } from "hono";
import { and, asc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { AdminCounselorOut, ClassResponse, StudentStat } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { notFound } from "../../lib/errors";
import { iso } from "../../lib/serialize";
import { pathInt, validate } from "../../lib/validation";
import { adminUser, type AuthEnv } from "../../middleware/auth";
import { classRoster, classSummaries, listClassRows, ownedClass } from "./stats";
import { IncludeInactiveQuery } from "./schemas";

const { counselor_class_members, counselor_classes, subscriptions, users } = schema;

export const counselorAdminRoutes = new Hono<AuthEnv>();

/**
 * GET /admin/counselors — every head counselor, oldest account first, with their totals.
 *
 * Four grouped queries rather than four per counselor. A counselor with no classes is absent
 * from all of them and reads as zeros, which is what the page wants to show anyway.
 */
counselorAdminRoutes.get("/admin/counselors", adminUser, async (c) => {
  const rows = await db
    .select()
    .from(users)
    .where(eq(users.role, "HEAD_COUNSELOR"))
    .orderBy(asc(users.id));
  if (rows.length === 0) return c.json([] as AdminCounselorOut[]);

  const ids = rows.map((u) => u.id);
  const now = new Date().toISOString();

  const classes = await db
    .select({
      counselor_id: counselor_classes.counselor_id,
      total: sql<number>`count(*)::int`,
      live: sql<number>`count(*) filter (where ${counselor_classes.is_active})::int`,
    })
    .from(counselor_classes)
    .where(inArray(counselor_classes.counselor_id, ids))
    .groupBy(counselor_classes.counselor_id);

  // Members of live classes only: an archived class is off the counselor's portal, so its
  // students are not part of what they currently look after.
  //
  // `count(distinct student_id)`, not `count(*)`: a student in two of the same counselor's
  // classes is two membership rows but one person, and the question this column answers is how
  // many people they look after. `active_member_count` on a single class is the other question
  // and still counts per class.
  const students = await db
    .select({
      counselor_id: counselor_classes.counselor_id,
      n: sql<number>`count(distinct ${counselor_class_members.student_id})::int`,
    })
    .from(counselor_class_members)
    .innerJoin(counselor_classes, eq(counselor_classes.id, counselor_class_members.class_id))
    .where(
      and(inArray(counselor_classes.counselor_id, ids), eq(counselor_classes.is_active, true)),
    )
    .groupBy(counselor_classes.counselor_id);

  // Distinct again, and for a second reason as well: a student with two live subscription rows
  // would otherwise be two active students.
  const active = await db
    .select({
      counselor_id: counselor_classes.counselor_id,
      n: sql<number>`count(distinct ${counselor_class_members.student_id})::int`,
    })
    .from(counselor_class_members)
    .innerJoin(counselor_classes, eq(counselor_classes.id, counselor_class_members.class_id))
    .innerJoin(subscriptions, eq(subscriptions.user_id, counselor_class_members.student_id))
    .where(
      and(
        inArray(counselor_classes.counselor_id, ids),
        eq(counselor_classes.is_active, true),
        ne(subscriptions.plan, "FREE"),
        or(isNull(subscriptions.expires_at), gt(subscriptions.expires_at, now)),
      ),
    )
    .groupBy(counselor_classes.counselor_id);

  const classBy = new Map(classes.map((r) => [r.counselor_id, r]));
  const studentBy = new Map(students.map((r) => [r.counselor_id, r.n]));
  const activeBy = new Map(active.map((r) => [r.counselor_id, r.n]));

  const body: AdminCounselorOut[] = rows.map((u) => ({
    id: u.id,
    full_name: u.full_name,
    email: u.email,
    phone: u.phone,
    is_active: u.is_active,
    created_at: iso(u.created_at)!,
    class_count: classBy.get(u.id)?.total ?? 0,
    active_class_count: classBy.get(u.id)?.live ?? 0,
    student_count: studentBy.get(u.id) ?? 0,
    active_student_count: activeBy.get(u.id) ?? 0,
  }));
  return c.json(body);
});

/** The counselor row itself, or the 404 every route under it shares. */
async function counselorOr404(counselorId: number) {
  const [row] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, counselorId), eq(users.role, "HEAD_COUNSELOR")))
    .limit(1);
  if (!row) throw notFound("Counselor not found");
  return row;
}

/**
 * GET /admin/counselors/{counselor_id}/classes — exactly what the counselor sees on their own
 * dashboard. `include_inactive` is the one thing the admin gets and they do not: the archived
 * classes, so a soft-deleted class can still be accounted for.
 */
counselorAdminRoutes.get(
  "/admin/counselors/:counselor_id/classes",
  adminUser,
  validate("query", IncludeInactiveQuery),
  async (c) => {
    const counselorId = pathInt(c, "counselor_id");
    await counselorOr404(counselorId);
    const { include_inactive } = c.req.valid("query");
    const body: ClassResponse[] = await classSummaries(
      await listClassRows(counselorId, include_inactive === true),
    );
    return c.json(body);
  },
);

/** GET /admin/counselors/{counselor_id}/classes/{class_id}/students — the counselor's roster. */
counselorAdminRoutes.get(
  "/admin/counselors/:counselor_id/classes/:class_id/students",
  adminUser,
  async (c) => {
    const counselorId = pathInt(c, "counselor_id");
    const classId = pathInt(c, "class_id");
    await counselorOr404(counselorId);
    // Not the admin's own id: the class must belong to the counselor in the URL, which is what
    // stops one counselor's classes being read through another's path.
    const cls = await ownedClass(classId, counselorId);
    const body: StudentStat[] = await classRoster(cls.id);
    return c.json(body);
  },
);

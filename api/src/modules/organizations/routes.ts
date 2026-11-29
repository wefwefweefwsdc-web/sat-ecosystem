/**
 * Port of backend/app/api/v1/endpoints/organizations.py — learning centres, schools and
 * tutoring companies: twelve routes over organizations, their classes and their assignments.
 *
 * Two things about the original shape everything below.
 *
 * **Nothing has a `response_model`.** Every handler is declared `-> dict`, so the dict literal
 * is what reaches the wire — keys in the order they are spelled, and datetimes written by an
 * explicit `.isoformat()`, which is Python's own `+00:00` form rather than Pydantic's `Z`.
 *
 * **Half the writes happen after the response is sent.** `get_db` commits in its teardown,
 * which FastAPI runs *after* the response has gone out, so a statement SQLAlchemy defers to
 * that commit cannot fail visibly: the client is told the write succeeded and the whole
 * transaction quietly rolls back. A statement the handler forces out early with
 * `await db.flush()` is the opposite — it fails inside the request and becomes Starlette's
 * plain-text 500. The split was confirmed against the running FastAPI server, route by route:
 *
 *   | write                                    | flushed where | a failure looks like |
 *   |------------------------------------------|---------------|----------------------|
 *   | `POST ""` — the organization             | in-handler    | 500, text/plain      |
 *   | `POST ""` — the owner membership         | at commit     | 201, nothing stored  |
 *   | `POST /{id}/members` — insert or reactivate | at commit  | 200, nothing stored  |
 *   | `POST /{id}/classes` — the class         | in-handler    | 500, text/plain      |
 *   | `POST /{id}/classes/{cid}/students`      | at commit     | 200, nothing stored  |
 *   | `POST /{id}/assignments` — the assignment| in-handler    | 500, text/plain      |
 *   | `POST /{id}/assignments` — the student rows | at commit  | 201, nothing stored — *the assignment too* |
 *
 * Other Python behaviours reproduced deliberately rather than "fixed":
 *   - `GET /{org_id}` does its own membership check and says "Organization not found", while
 *     every other route goes through the helper and says "Organization not found or not a
 *     member". Two messages for one condition.
 *   - `_verify_org_admin` accepts `teacher` alongside `owner` and `admin`, so a teacher can
 *     read the member list, create classes and publish assignments.
 *   - Neither class route checks that `class_id` belongs to `org_id`. Any organization admin
 *     can list and enrol into any class in the database by guessing its id. Left as it is;
 *     changing it is a behaviour change, not a port.
 *   - `if user_id:` and `if class_id:` are truthiness tests, so `user_id=0` falls through to
 *     the email branch and `class_id=0` silently drops the filter.
 *   - `list_my_organizations`, `list_organization_members` and `list_class_students` have no
 *     ORDER BY at all, so what FastAPI answers with is the order the sequential scan happens
 *     to yield: insertion order for a table that has only ever grown, and something else once
 *     deletes have left reclaimable slots for later rows to be written into. The port pins
 *     each query to the row id, which is the order the rows were written and the only one a
 *     client could rely on. The parity harness sorts these lists before comparing them for
 *     exactly this reason — see `membersById` in scripts/parity.ts.
 *   - The dashboard's `average_score` is `float(x) if x else None`, so an average of exactly
 *     zero is reported as no average.
 *   - `content_ids` is a SQLAlchemy JSON column, which writes Python `None` as the JSON value
 *     `null` rather than SQL NULL. `sql`'null'::jsonb`` keeps that byte-identical.
 */
import { Hono } from "hono";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import {
  OrgAddMemberQuery,
  OrgAssignmentCreate,
  OrgAssignmentsQuery,
  OrganizationCreate,
  OrgClassCreate,
  OrgMembersQuery,
  type OrgAssignmentCreatedOut,
  type OrgAssignmentOut,
  type OrgClassStudentOut,
  type OrgCreatedOut,
  type OrgDashboardOut,
  type OrgMemberOut,
  type OrgSummary,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { pyIsoformat } from "../../lib/serialize";
import { paramInts, parseOrThrow, pathInt, pathInts, validate } from "../../lib/validation";
import { activeUser, getUser, type AuthEnv } from "../../middleware/auth";

const {
  assignment_submissions,
  assignments,
  class_students,
  classes,
  organization_members,
  organizations,
  student_assignments,
  test_attempts,
  users,
} = schema;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The deferred-commit dance, once, for the two routes that need it.
 *
 * `body` runs inside a single transaction and calls `capture` at the point SQLAlchemy's
 * in-handler `await db.flush()` would have returned — that is, as soon as the row whose failure
 * the client *is* allowed to see has been written. Anything after the capture is a statement
 * SQLAlchemy would have left for the commit that happens once the response is already on the
 * wire: if it fails, the whole transaction rolls back and the caller still gets its 2xx body,
 * holding an id for a row that no longer exists. Anything before the capture fails normally,
 * which is the plain-text 500.
 */
async function deferredCommit<T>(
  body: (tx: Tx, capture: (value: T) => void) => Promise<void>,
): Promise<T> {
  const held: { value?: T } = {};
  try {
    await db.transaction((tx) => body(tx, (value) => { held.value = value; }));
  } catch (err) {
    if (held.value === undefined) throw err;
  }
  const value = held.value;
  // Unreachable: the catch above rethrows whenever nothing was captured.
  if (value === undefined) throw new Error("deferredCommit: nothing was captured");
  return value;
}

type Membership = typeof organization_members.$inferSelect;

/** `_verify_org_membership` — an active membership, or a 404 that does not admit the org exists. */
async function verifyOrgMembership(orgId: number, userId: number): Promise<Membership> {
  const [membership] = await db
    .select()
    .from(organization_members)
    .where(
      and(
        eq(organization_members.organization_id, orgId),
        eq(organization_members.user_id, userId),
        eq(organization_members.is_active, true),
      ),
    )
    .limit(1);
  if (!membership) throw notFound("Organization not found or not a member");
  return membership;
}

/** `_verify_org_admin` — membership first, then the role gate. `teacher` counts as an admin here. */
async function verifyOrgAdmin(orgId: number, userId: number): Promise<Membership> {
  const membership = await verifyOrgMembership(orgId, userId);
  if (!["owner", "admin", "teacher"].includes(membership.role)) {
    throw forbidden("Insufficient permissions");
  }
  return membership;
}

export const organizationsRoutes = new Hono<AuthEnv>()
  /** GET /organizations — every organization the caller is an active member of. */
  .get("/", activeUser, async (c) => {
    const me = getUser(c);
    const rows = await db
      .select({
        id: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        org_type: organizations.org_type,
        logo_url: organizations.logo_url,
        my_role: organization_members.role,
      })
      .from(organization_members)
      .innerJoin(organizations, eq(organizations.id, organization_members.organization_id))
      .where(
        and(
          eq(organization_members.user_id, me.id),
          eq(organization_members.is_active, true),
        ),
      )
      .orderBy(organization_members.id);

    return c.json({ organizations: rows satisfies OrgSummary[] });
  })

  /**
   * POST /organizations — create one and become its owner.
   *
   * The slug check is a SELECT, so two simultaneous creates both pass it and the second one
   * hits `ix_organizations_slug` at the flush: a 500, not the 400 the check promised.
   */
  .post("/", activeUser, validate("json", OrganizationCreate), async (c) => {
    const me = getUser(c);
    const data = c.req.valid("json");

    const [taken] = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, data.slug))
      .limit(1);
    if (taken) throw badRequest("Organization with this slug already exists");

    const out = await deferredCommit<OrgCreatedOut>(async (tx, capture) => {
      const [org] = await tx
        .insert(organizations)
        .values({
          name: data.name,
          slug: data.slug,
          description: data.description,
          org_type: data.org_type,
          email: data.email,
          phone: data.phone,
          address: data.address,
          // Both defaults live on the Python model, not on the column.
          is_active: true,
        })
        .returning({ id: organizations.id, slug: organizations.slug });
      capture({ id: org!.id, slug: org!.slug, message: "Organization created" });

      await tx.insert(organization_members).values({
        organization_id: org!.id,
        user_id: me.id,
        role: "owner",
        is_active: true,
      });
    });

    return c.json(out, 201);
  })

  /** GET /organizations/{org_id} — the organization plus the caller's role and two counts. */
  .get("/:org_id", activeUser, async (c) => {
    const me = getUser(c);
    const orgId = pathInt(c, "org_id");

    // Spelled out rather than routed through the helper, because this one route answers with a
    // different message for the same condition.
    const [membership] = await db
      .select({ role: organization_members.role })
      .from(organization_members)
      .where(
        and(
          eq(organization_members.organization_id, orgId),
          eq(organization_members.user_id, me.id),
          eq(organization_members.is_active, true),
        ),
      )
      .limit(1);
    if (!membership) throw notFound("Organization not found");

    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    // `scalar_one()` on the Python side: an organization that vanished between the two queries
    // is an unhandled exception, not a 404.
    if (!org) throw new Error(`organization ${orgId} disappeared between queries`);

    const [memberCount] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(organization_members)
      .where(
        and(
          eq(organization_members.organization_id, orgId),
          eq(organization_members.is_active, true),
        ),
      );
    const [classCount] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(classes)
      .where(and(eq(classes.organization_id, orgId), eq(classes.is_active, true)));

    return c.json({
      id: org.id,
      name: org.name,
      slug: org.slug,
      description: org.description,
      org_type: org.org_type,
      logo_url: org.logo_url,
      website: org.website,
      email: org.email,
      phone: org.phone,
      address: org.address,
      my_role: membership.role,
      member_count: memberCount?.n ?? 0,
      class_count: classCount?.n ?? 0,
    });
  })

  /** GET /organizations/{org_id}/members — the member list, paginated, admins only. */
  .get("/:org_id/members", activeUser, async (c) => {
    const me = getUser(c);
    const orgId = pathInt(c, "org_id");
    const { role, page, page_size } = parseOrThrow("query", OrgMembersQuery, c.req.query());
    await verifyOrgAdmin(orgId, me.id);

    const where = and(
      eq(organization_members.organization_id, orgId),
      eq(organization_members.is_active, true),
      // `if role:` — an empty `?role=` is no filter at all.
      role ? eq(organization_members.role, role) : undefined,
    );

    const [count] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(organization_members)
      .where(where);

    const rows = await db
      .select({
        id: organization_members.id,
        user_id: users.id,
        email: users.email,
        full_name: users.full_name,
        role: organization_members.role,
        grade_level: organization_members.grade_level,
        target_score: organization_members.target_score,
        test_date: organization_members.test_date,
        created_at: organization_members.created_at,
      })
      .from(organization_members)
      .innerJoin(users, eq(users.id, organization_members.user_id))
      .where(where)
      .orderBy(organization_members.id)
      .offset((page - 1) * page_size)
      .limit(page_size);

    const members: OrgMemberOut[] = rows.map((m) => ({
      id: m.id,
      user_id: m.user_id,
      email: m.email,
      full_name: m.full_name,
      role: m.role,
      grade_level: m.grade_level,
      target_score: m.target_score,
      test_date: pyIsoformat(m.test_date),
      joined_at: pyIsoformat(m.created_at),
    }));

    return c.json({ members, total: count?.n ?? 0, page, page_size });
  })

  /**
   * POST /organizations/{org_id}/members — add one, by id or by email.
   *
   * A 200, not a 201, and the payload is entirely in the query string. The insert and the
   * reactivating update are both left to the commit, so neither can report a failure: an
   * over-long `role` (the column is `varchar(50)`) comes back as "Member added" and stores
   * nothing.
   */
  .post("/:org_id/members", activeUser, async (c) => {
    const me = getUser(c);
    const orgId = pathInt(c, "org_id");
    const { user_id, email, role } = parseOrThrow("query", OrgAddMemberQuery, c.req.query());
    await verifyOrgAdmin(orgId, me.id);

    let found;
    if (user_id) {
      [found] = await db.select().from(users).where(eq(users.id, user_id)).limit(1);
    } else if (email) {
      [found] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    } else {
      throw badRequest("Either user_id or email is required");
    }
    if (!found) throw notFound("User not found");

    // Deliberately not filtered by `is_active`: a deactivated membership is reactivated rather
    // than duplicated, which is also what keeps `uq_org_user` out of the picture.
    const [existing] = await db
      .select({ id: organization_members.id, is_active: organization_members.is_active })
      .from(organization_members)
      .where(
        and(
          eq(organization_members.organization_id, orgId),
          eq(organization_members.user_id, found.id),
        ),
      )
      .limit(1);

    if (existing) {
      if (existing.is_active) throw badRequest("User is already a member");
      try {
        await db
          .update(organization_members)
          .set({ is_active: true, role })
          .where(eq(organization_members.id, existing.id));
      } catch {
        // Flushed at commit time, after the response — invisible to the client.
      }
      return c.json({ message: "Member reactivated" });
    }

    try {
      await db.insert(organization_members).values({
        organization_id: orgId,
        user_id: found.id,
        role,
        is_active: true,
      });
    } catch {
      // Same: the client is told it worked either way.
    }
    return c.json({ message: "Member added", user_id: found.id });
  })

  /** GET /organizations/{org_id}/classes — any member; students see only the classes they are in. */
  .get("/:org_id/classes", activeUser, async (c) => {
    const me = getUser(c);
    const orgId = pathInt(c, "org_id");
    const membership = await verifyOrgMembership(orgId, me.id);

    const columns = {
      id: classes.id,
      name: classes.name,
      description: classes.description,
      schedule: classes.schedule,
      teacher_id: classes.teacher_id,
    };
    const mine = and(eq(classes.organization_id, orgId), eq(classes.is_active, true));

    const rows =
      membership.role === "student"
        ? await db
            .select(columns)
            .from(classes)
            .innerJoin(class_students, eq(class_students.class_id, classes.id))
            .where(
              and(
                mine,
                eq(class_students.student_id, me.id),
                eq(class_students.is_active, true),
              ),
            )
            .orderBy(desc(classes.created_at))
        : await db.select(columns).from(classes).where(mine).orderBy(desc(classes.created_at));

    return c.json({ classes: rows });
  })

  /**
   * POST /organizations/{org_id}/classes — the only write in this file that is flushed inside
   * the handler and has no second, deferred statement. A `schedule` longer than the column's
   * 255 characters therefore reaches the client as the plain-text 500, not as a 201.
   */
  .post("/:org_id/classes", activeUser, validate("json", OrgClassCreate), async (c) => {
    const me = getUser(c);
    const orgId = pathInt(c, "org_id");
    const data = c.req.valid("json");
    await verifyOrgAdmin(orgId, me.id);

    const [created] = await db
      .insert(classes)
      .values({
        organization_id: orgId,
        teacher_id: me.id,
        name: data.name,
        description: data.description,
        schedule: data.schedule,
        start_date: data.start_date,
        end_date: data.end_date,
        is_active: true,
      })
      .returning({ id: classes.id });

    return c.json({ id: created!.id, message: "Class created" }, 201);
  })

  /**
   * GET /organizations/{org_id}/classes/{class_id}/students — the roster with two stats.
   *
   * Both stats are of the student's whole history on the platform: every completed attempt,
   * whoever set it. Neither is scoped to this class or this organization.
   */
  .get("/:org_id/classes/:class_id/students", activeUser, async (c) => {
    const me = getUser(c);
    const [orgId, classId] = pathInts(c, "org_id", "class_id");
    await verifyOrgAdmin(orgId, me.id);

    const rows = await db
      .select({
        user_id: users.id,
        email: users.email,
        full_name: users.full_name,
        enrolled_at: class_students.enrolled_at,
      })
      .from(class_students)
      .innerJoin(users, eq(users.id, class_students.student_id))
      .where(and(eq(class_students.class_id, classId), eq(class_students.is_active, true)))
      .orderBy(class_students.id);

    const students: OrgClassStudentOut[] = [];
    for (const row of rows) {
      const [latest] = await db
        .select({ total_score: test_attempts.total_score })
        .from(test_attempts)
        .where(
          and(eq(test_attempts.user_id, row.user_id), eq(test_attempts.status, "COMPLETED")),
        )
        .orderBy(desc(test_attempts.completed_at))
        .limit(1);
      const [count] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(test_attempts)
        .where(
          and(eq(test_attempts.user_id, row.user_id), eq(test_attempts.status, "COMPLETED")),
        );

      students.push({
        user_id: row.user_id,
        email: row.email,
        full_name: row.full_name,
        enrolled_at: pyIsoformat(row.enrolled_at),
        latest_score: latest?.total_score ?? null,
        tests_completed: count?.n ?? 0,
      });
    }

    return c.json({ students });
  })

  /**
   * POST /organizations/{org_id}/classes/{class_id}/students — enrol one.
   *
   * `student_id` is a required query parameter, and FastAPI answers a bad path *and* a bad
   * query in one 422 with the path issue first — which is why the three are read together by
   * `paramInts` rather than through a `validate("query")` that would never be reached.
   * The single write is deferred, so a `class_id` that does not exist is answered "Student
   * added to class" and then rolled back against the foreign key.
   */
  .post("/:org_id/classes/:class_id/students", activeUser, async (c) => {
    const me = getUser(c);
    const {
      org_id: orgId,
      class_id: classId,
      student_id: studentId,
    } = paramInts(c, ["org_id", "class_id"], ["student_id"]);
    await verifyOrgAdmin(orgId, me.id);

    const [member] = await db
      .select({ id: organization_members.id })
      .from(organization_members)
      .where(
        and(
          eq(organization_members.organization_id, orgId),
          eq(organization_members.user_id, studentId),
          eq(organization_members.is_active, true),
        ),
      )
      .limit(1);
    if (!member) throw badRequest("User is not a member of this organization");

    const [existing] = await db
      .select({ id: class_students.id, is_active: class_students.is_active })
      .from(class_students)
      .where(
        and(eq(class_students.class_id, classId), eq(class_students.student_id, studentId)),
      )
      .limit(1);

    if (existing) {
      if (existing.is_active) throw badRequest("Student is already in this class");
      try {
        await db
          .update(class_students)
          .set({ is_active: true })
          .where(eq(class_students.id, existing.id));
      } catch {
        // Deferred to the commit; the client hears nothing about it.
      }
      return c.json({ message: "Student re-added to class" });
    }

    try {
      await db.insert(class_students).values({
        class_id: classId,
        student_id: studentId,
        enrolled_at: new Date().toISOString(),
        is_active: true,
      });
    } catch {
      // Same.
    }
    return c.json({ message: "Student added to class" });
  })

  /**
   * GET /organizations/{org_id}/assignments — published assignments, with the caller's own
   * submission status stitched onto each one.
   */
  .get("/:org_id/assignments", activeUser, async (c) => {
    const me = getUser(c);
    const orgId = pathInt(c, "org_id");
    const { class_id } = parseOrThrow("query", OrgAssignmentsQuery, c.req.query());
    const membership = await verifyOrgMembership(orgId, me.id);

    const conditions = [
      eq(assignments.organization_id, orgId),
      eq(assignments.is_published, true),
    ];
    // `if class_id:` — 0 means "no filter", not "class zero".
    if (class_id) conditions.push(eq(assignments.class_id, class_id));
    if (membership.role === "student") {
      conditions.push(
        or(
          inArray(
            assignments.class_id,
            db
              .select({ class_id: class_students.class_id })
              .from(class_students)
              .where(
                and(
                  eq(class_students.student_id, me.id),
                  eq(class_students.is_active, true),
                ),
              ),
          ),
          inArray(
            assignments.id,
            db
              .select({ assignment_id: student_assignments.assignment_id })
              .from(student_assignments)
              .where(eq(student_assignments.student_id, me.id)),
          ),
        )!,
      );
    }

    const rows = await db
      .select({
        id: assignments.id,
        title: assignments.title,
        description: assignments.description,
        assignment_type: assignments.assignment_type,
        due_date: assignments.due_date,
        class_id: assignments.class_id,
      })
      .from(assignments)
      .where(and(...conditions))
      // Plain ASC, which in Postgres puts the undated assignments last.
      .orderBy(assignments.due_date);

    const out: OrgAssignmentOut[] = [];
    for (const a of rows) {
      const found = await db
        .select({ status: assignment_submissions.status, grade: assignment_submissions.grade })
        .from(assignment_submissions)
        .where(
          and(
            eq(assignment_submissions.assignment_id, a.id),
            eq(assignment_submissions.student_id, me.id),
          ),
        )
        .limit(2);
      // `scalar_one_or_none()`: `uq_submission` also spans `test_attempt_id`, so a student with
      // two submissions of one assignment makes this route raise rather than pick one.
      if (found.length > 1) {
        throw new Error(`multiple submissions for assignment ${a.id} by user ${me.id}`);
      }
      const sub = found[0];

      out.push({
        id: a.id,
        title: a.title,
        description: a.description,
        assignment_type: a.assignment_type,
        due_date: pyIsoformat(a.due_date),
        class_id: a.class_id,
        submission_status: sub ? sub.status : "not_started",
        grade: sub ? sub.grade : null,
      });
    }

    return c.json({ assignments: out });
  })

  /**
   * POST /organizations/{org_id}/assignments — create and publish one.
   *
   * The assignment row is flushed inside the handler so its own failures are 500s, but the
   * per-student rows are not: a duplicate or unknown `student_ids` entry answers 201 with an id
   * and then rolls the assignment away with it. The id is still consumed from the sequence.
   */
  .post("/:org_id/assignments", activeUser, validate("json", OrgAssignmentCreate), async (c) => {
    const me = getUser(c);
    const orgId = pathInt(c, "org_id");
    const data = c.req.valid("json");
    await verifyOrgAdmin(orgId, me.id);

    const out = await deferredCommit<OrgAssignmentCreatedOut>(async (tx, capture) => {
      const [created] = await tx
        .insert(assignments)
        .values({
          organization_id: orgId,
          created_by_id: me.id,
          title: data.title,
          description: data.description,
          class_id: data.class_id,
          assignment_type: data.assignment_type,
          test_id: data.test_id,
          // SQLAlchemy's JSON column writes `None` as the JSON value `null`, not SQL NULL.
          content_ids: data.content_ids === null ? sql`'null'::jsonb` : data.content_ids,
          due_date: data.due_date,
          max_attempts: data.max_attempts,
          // On the Python model, not on the column.
          allow_late_submission: true,
          // The model defaults this to False and the route overrides it.
          is_published: true,
        })
        .returning({ id: assignments.id });
      capture({ id: created!.id, message: "Assignment created" });

      // `if data.student_ids:` — `[]` and `null` both mean "nobody in particular".
      if (data.student_ids && data.student_ids.length > 0) {
        await tx.insert(student_assignments).values(
          data.student_ids.map((student_id) => ({
            assignment_id: created!.id,
            student_id,
          })),
        );
      }
    });

    return c.json(out, 201);
  })

  /** GET /organizations/{org_id}/dashboard — five numbers for the admin landing page. */
  .get("/:org_id/dashboard", activeUser, async (c) => {
    const me = getUser(c);
    const orgId = pathInt(c, "org_id");
    await verifyOrgAdmin(orgId, me.id);

    const counts = await db
      .select({ role: organization_members.role, n: sql<number>`count(*)::int` })
      .from(organization_members)
      .where(
        and(
          eq(organization_members.organization_id, orgId),
          eq(organization_members.is_active, true),
        ),
      )
      .groupBy(organization_members.role);
    const member_counts: Record<string, number> = {};
    for (const row of counts) member_counts[row.role] = row.n;

    const [classCount] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(classes)
      .where(and(eq(classes.organization_id, orgId), eq(classes.is_active, true)));

    const studentRows = await db
      .select({ user_id: organization_members.user_id })
      .from(organization_members)
      .where(
        and(
          eq(organization_members.organization_id, orgId),
          eq(organization_members.role, "student"),
          eq(organization_members.is_active, true),
        ),
      );
    const studentIds = studentRows.map((r) => r.user_id);

    let tests_completed = 0;
    let average_score: number | null = null;
    if (studentIds.length > 0) {
      const [stats] = await db
        .select({
          n: sql<number>`count(*)::int`,
          avg: sql<string | null>`avg(${test_attempts.total_score})`,
        })
        .from(test_attempts)
        .where(
          and(
            inArray(test_attempts.user_id, studentIds),
            eq(test_attempts.status, "COMPLETED"),
          ),
        );
      tests_completed = stats?.n ?? 0;
      // `float(row[1]) if row[1] else None` — an average of exactly zero is reported as none.
      const avg = stats?.avg == null ? null : Number(stats.avg);
      average_score = avg ? avg : null;
    }

    const out: OrgDashboardOut = {
      member_counts,
      class_count: classCount?.n ?? 0,
      student_count: studentIds.length,
      tests_completed,
      average_score,
    };
    return c.json(out);
  });

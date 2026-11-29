/**
 * Port of backend/tests/test_organizations.py, plus the behaviour that suite never looks at.
 *
 * The pytest file checks thirteen happy paths and one duplicate slug. Everything after
 * `describe("quirks the pytest suite never reaches")` was written against the FastAPI source
 * and then confirmed against the running server, because it is the part a reader would get
 * wrong:
 *
 *   - `GET /{org_id}` answers "Organization not found" while every other route answers
 *     "Organization not found or not a member" for the identical condition;
 *   - `_verify_org_admin` lets a `teacher` do everything an `owner` can;
 *   - neither class route checks that the class belongs to the organization;
 *   - `if user_id:` makes `?user_id=0` fall through to the email branch;
 *   - four writes are left to the commit that happens *after* the response, so the client is
 *     told they succeeded and the transaction rolls back — the rows are never there.
 *
 * Fixture organizations carry a `bun-test-` slug prefix so cleanup can find them again; classes,
 * members, assignments and enrolments all cascade from the organization row.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { and, eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import {
  authHeaders,
  cleanup,
  cleanupSat,
  createFullSat,
  createUser,
  get,
  post,
  testTeacher,
  tokenFor,
  type DbUser,
  type SatFixture,
} from "./helpers";

const SLUG = "bun-test-";

let owner: DbUser;
let ownerToken: string;
let teacher: DbUser;
let teacherToken: string;
let outsider: DbUser;
let outsiderToken: string;

const asOwner = () => ({ headers: authHeaders(ownerToken) });
const asTeacher = () => ({ headers: authHeaders(teacherToken) });
const asOutsider = () => ({ headers: authHeaders(outsiderToken) });

async function cleanupOrgs() {
  await db.delete(schema.organizations).where(like(schema.organizations.slug, `${SLUG}%`));
}

/** An organization row written straight to the database, the way the pytest fixtures do it. */
async function createOrg(name: string, slug: string) {
  const [org] = await db
    .insert(schema.organizations)
    .values({ name, slug: `${SLUG}${slug}`, org_type: "learning_center", is_active: true })
    .returning();
  return org!;
}

async function addMember(orgId: number, userId: number, role: string, is_active = true) {
  const [row] = await db
    .insert(schema.organization_members)
    .values({ organization_id: orgId, user_id: userId, role, is_active })
    .returning();
  return row!;
}

async function createClass(orgId: number, name: string, teacherId: number | null = null) {
  const [row] = await db
    .insert(schema.classes)
    .values({ organization_id: orgId, name, teacher_id: teacherId, is_active: true })
    .returning();
  return row!;
}

beforeEach(async () => {
  await cleanup();
  await cleanupOrgs();
  owner = await createUser({ email: "org-owner@test.com", full_name: "Org Owner" });
  ownerToken = await tokenFor(owner);
  teacher = await testTeacher();
  teacherToken = await tokenFor(teacher);
  outsider = await createUser({ email: "org-outsider@test.com", full_name: "Org Outsider" });
  outsiderToken = await tokenFor(outsider);
});

afterAll(async () => {
  await cleanupOrgs();
  await cleanupSat();
  await cleanup();
});

// ---------------------------------------------------------------------------------------------
// TestOrganizationCreation
// ---------------------------------------------------------------------------------------------

describe("creating organizations", () => {
  test("creates one and makes the caller its owner", async () => {
    const res = await post("/organizations", {
      ...asOwner(),
      json: {
        name: "Test Learning Center",
        slug: `${SLUG}test-learning-center`,
        description: "A test learning center",
        org_type: "learning_center",
        email: "contact@testcenter.com",
      },
    });

    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data).toEqual({
      id: expect.any(Number),
      slug: `${SLUG}test-learning-center`,
      message: "Organization created",
    });

    // The membership is the deferred half of the write, so this also proves the commit ran.
    const [membership] = await db
      .select()
      .from(schema.organization_members)
      .where(eq(schema.organization_members.organization_id, data.id));
    expect(membership?.user_id).toBe(owner.id);
    expect(membership?.role).toBe("owner");
    expect(membership?.is_active).toBe(true);
  });

  test("a duplicate slug is a 400", async () => {
    await createOrg("Existing Center", "existing-center");

    const res = await post("/organizations", {
      ...asOwner(),
      json: { name: "Another Center", slug: `${SLUG}existing-center` },
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ detail: "Organization with this slug already exists" });
  });

  test("the defaults the Python model supplies, not the column", async () => {
    const res = await post("/organizations", {
      ...asOwner(),
      json: { name: "Defaults", slug: `${SLUG}defaults` },
    });
    expect(res.status).toBe(201);
    const { id } = await res.json();

    const [org] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, id));
    expect(org?.org_type).toBe("learning_center");
    expect(org?.is_active).toBe(true);
    expect(org?.description).toBeNull();
    expect(org?.email).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// TestOrganizationMembership
// ---------------------------------------------------------------------------------------------

describe("membership", () => {
  test("lists the organizations I belong to", async () => {
    const org = await createOrg("My Center", "my-center");
    await addMember(org.id, owner.id, "student");

    const res = await get("/organizations", asOwner());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.organizations).toEqual([
      {
        id: org.id,
        name: "My Center",
        slug: `${SLUG}my-center`,
        org_type: "learning_center",
        logo_url: null,
        my_role: "student",
      },
    ]);
  });

  test("a deactivated membership drops out of the list", async () => {
    const org = await createOrg("Gone Center", "gone-center");
    await addMember(org.id, owner.id, "student", false);

    const res = await get("/organizations", asOwner());
    expect((await res.json()).organizations).toEqual([]);
  });

  test("the detail route carries my role and both counts", async () => {
    const org = await createOrg("Detail Center", "detail-center");
    await addMember(org.id, owner.id, "owner");
    await addMember(org.id, teacher.id, "teacher");
    await createClass(org.id, "A class");

    const res = await get(`/organizations/${org.id}`, asOwner());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: org.id,
      name: "Detail Center",
      slug: `${SLUG}detail-center`,
      description: null,
      org_type: "learning_center",
      logo_url: null,
      website: null,
      email: null,
      phone: null,
      address: null,
      my_role: "owner",
      member_count: 2,
      class_count: 1,
    });
  });

  test("a non-member gets 404 — and this one route's wording is the short one", async () => {
    const org = await createOrg("Private Center", "private-center");

    const res = await get(`/organizations/${org.id}`, asOutsider());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Organization not found" });
  });
});

// ---------------------------------------------------------------------------------------------
// TestOrganizationMembers
// ---------------------------------------------------------------------------------------------

describe("members", () => {
  test("lists them with the total", async () => {
    const org = await createOrg("Members Center", "members-center");
    const ownerRow = await addMember(org.id, owner.id, "owner");
    const teacherRow = await addMember(org.id, teacher.id, "teacher");

    const res = await get(`/organizations/${org.id}/members`, asOwner());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.total).toBe(2);
    expect(data.page).toBe(1);
    expect(data.page_size).toBe(50);
    expect(data.members).toEqual([
      {
        id: ownerRow.id,
        user_id: owner.id,
        email: "org-owner@test.com",
        full_name: "Org Owner",
        role: "owner",
        grade_level: null,
        target_score: null,
        test_date: null,
        joined_at: expect.stringContaining("+00:00"),
      },
      {
        id: teacherRow.id,
        user_id: teacher.id,
        email: "teacher@test.com",
        full_name: "Test Teacher",
        role: "teacher",
        grade_level: null,
        target_score: null,
        test_date: null,
        joined_at: expect.stringContaining("+00:00"),
      },
    ]);
  });

  test("?role= filters, and page/page_size paginate", async () => {
    const org = await createOrg("Paged Center", "paged-center");
    await addMember(org.id, owner.id, "owner");
    await addMember(org.id, teacher.id, "teacher");

    const filtered = await get(`/organizations/${org.id}/members?role=teacher`, asOwner());
    const f = await filtered.json();
    expect(f.total).toBe(1);
    expect(f.members.map((m: { user_id: number }) => m.user_id)).toEqual([teacher.id]);

    const paged = await get(`/organizations/${org.id}/members?page=2&page_size=1`, asOwner());
    const p = await paged.json();
    expect(p.total).toBe(2);
    expect(p.page).toBe(2);
    expect(p.page_size).toBe(1);
    expect(p.members.map((m: { user_id: number }) => m.user_id)).toEqual([teacher.id]);
  });

  test("adds one by user_id — a 200, not a 201", async () => {
    const org = await createOrg("Add Member Center", "add-member-center");
    await addMember(org.id, owner.id, "owner");

    const res = await post(
      `/organizations/${org.id}/members?user_id=${teacher.id}&role=teacher`,
      asOwner(),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "Member added", user_id: teacher.id });

    const [row] = await db
      .select()
      .from(schema.organization_members)
      .where(
        and(
          eq(schema.organization_members.organization_id, org.id),
          eq(schema.organization_members.user_id, teacher.id),
        ),
      );
    expect(row?.role).toBe("teacher");
  });

  test("adds one by email, defaulting the role to student", async () => {
    const org = await createOrg("Email Center", "email-center");
    await addMember(org.id, owner.id, "owner");

    const res = await post(
      `/organizations/${org.id}/members?email=${encodeURIComponent(teacher.email)}`,
      asOwner(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "Member added", user_id: teacher.id });

    const [row] = await db
      .select()
      .from(schema.organization_members)
      .where(eq(schema.organization_members.user_id, teacher.id));
    expect(row?.role).toBe("student");
  });

  test("re-adding an active member is a 400; a deactivated one is reactivated", async () => {
    const org = await createOrg("Reactivate Center", "reactivate-center");
    await addMember(org.id, owner.id, "owner");
    const gone = await addMember(org.id, teacher.id, "student", false);

    const revived = await post(
      `/organizations/${org.id}/members?user_id=${teacher.id}&role=teacher`,
      asOwner(),
    );
    expect(revived.status).toBe(200);
    // No `user_id` on this branch — the two answers of one route have different shapes.
    expect(await revived.json()).toEqual({ message: "Member reactivated" });

    const [row] = await db
      .select()
      .from(schema.organization_members)
      .where(eq(schema.organization_members.id, gone.id));
    expect(row?.is_active).toBe(true);
    expect(row?.role).toBe("teacher");

    const again = await post(
      `/organizations/${org.id}/members?user_id=${teacher.id}`,
      asOwner(),
    );
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ detail: "User is already a member" });
  });
});

// ---------------------------------------------------------------------------------------------
// TestClasses
// ---------------------------------------------------------------------------------------------

describe("classes", () => {
  test("creates one, with the caller as its teacher", async () => {
    const org = await createOrg("Class Center", "class-center");
    await addMember(org.id, owner.id, "owner");

    const res = await post(`/organizations/${org.id}/classes`, {
      ...asOwner(),
      json: {
        name: "SAT Prep Fall 2024",
        description: "Intensive SAT preparation",
        schedule: "Mon/Wed 4-6pm",
      },
    });

    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data).toEqual({ id: expect.any(Number), message: "Class created" });

    const [row] = await db.select().from(schema.classes).where(eq(schema.classes.id, data.id));
    expect(row?.teacher_id).toBe(owner.id);
    expect(row?.organization_id).toBe(org.id);
    expect(row?.is_active).toBe(true);
    expect(row?.start_date).toBeNull();
  });

  test("lists them, newest first", async () => {
    const org = await createOrg("List Class Center", "list-class-center");
    await addMember(org.id, owner.id, "owner");
    const first = await createClass(org.id, "Test Class", owner.id);

    const res = await get(`/organizations/${org.id}/classes`, asOwner());
    expect(res.status).toBe(200);
    expect((await res.json()).classes).toEqual([
      {
        id: first.id,
        name: "Test Class",
        description: null,
        schedule: null,
        teacher_id: owner.id,
      },
    ]);
  });

  test("a student sees only the classes they are enrolled in", async () => {
    const org = await createOrg("Student View Center", "student-view-center");
    await addMember(org.id, owner.id, "student");
    const mine = await createClass(org.id, "Mine");
    await createClass(org.id, "Not mine");
    await db.insert(schema.class_students).values({
      class_id: mine.id,
      student_id: owner.id,
      enrolled_at: new Date().toISOString(),
      is_active: true,
    });

    const res = await get(`/organizations/${org.id}/classes`, asOwner());
    const names = (await res.json()).classes.map((c: { name: string }) => c.name);
    expect(names).toEqual(["Mine"]);
  });

  test("adds a student to a class", async () => {
    const org = await createOrg("Student Class Center", "student-class-center");
    await addMember(org.id, owner.id, "owner");
    await addMember(org.id, teacher.id, "student");
    const klass = await createClass(org.id, "Test Class", owner.id);

    const res = await post(
      `/organizations/${org.id}/classes/${klass.id}/students?student_id=${teacher.id}`,
      asOwner(),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "Student added to class" });

    const [row] = await db
      .select()
      .from(schema.class_students)
      .where(eq(schema.class_students.class_id, klass.id));
    expect(row?.student_id).toBe(teacher.id);
    expect(row?.is_active).toBe(true);
    expect(row?.enrolled_at).not.toBeNull();
  });

  test("a second enrolment is a 400; a deactivated one is re-added", async () => {
    const org = await createOrg("Reenrol Center", "reenrol-center");
    await addMember(org.id, owner.id, "owner");
    await addMember(org.id, teacher.id, "student");
    const klass = await createClass(org.id, "Test Class", owner.id);
    const url = `/organizations/${org.id}/classes/${klass.id}/students?student_id=${teacher.id}`;

    expect((await post(url, asOwner())).status).toBe(200);

    const dup = await post(url, asOwner());
    expect(dup.status).toBe(400);
    expect(await dup.json()).toEqual({ detail: "Student is already in this class" });

    await db
      .update(schema.class_students)
      .set({ is_active: false })
      .where(eq(schema.class_students.class_id, klass.id));

    const again = await post(url, asOwner());
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ message: "Student re-added to class" });
  });

  test("enrolling someone who is not an org member is a 400", async () => {
    const org = await createOrg("Stranger Center", "stranger-center");
    await addMember(org.id, owner.id, "owner");
    const klass = await createClass(org.id, "Test Class", owner.id);

    const res = await post(
      `/organizations/${org.id}/classes/${klass.id}/students?student_id=${outsider.id}`,
      asOwner(),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ detail: "User is not a member of this organization" });
  });

  test("the roster carries each student's platform-wide stats", async () => {
    const sat: SatFixture = await createFullSat(2, 2);
    const org = await createOrg("Roster Center", "roster-center");
    await addMember(org.id, owner.id, "owner");
    await addMember(org.id, teacher.id, "student");
    const klass = await createClass(org.id, "Test Class", owner.id);
    await db.insert(schema.class_students).values({
      class_id: klass.id,
      student_id: teacher.id,
      enrolled_at: new Date().toISOString(),
      is_active: true,
    });
    await db.insert(schema.test_attempts).values([
      {
        user_id: teacher.id,
        test_id: sat.test.id,
        status: "COMPLETED",
        started_at: "2026-01-01T10:00:00+00:00",
        completed_at: "2026-01-01T11:00:00+00:00",
        current_question_number: 1,
        total_score: 1100,
      },
      {
        user_id: teacher.id,
        test_id: sat.test.id,
        status: "COMPLETED",
        started_at: "2026-02-01T10:00:00+00:00",
        completed_at: "2026-02-01T11:00:00+00:00",
        current_question_number: 1,
        total_score: 1300,
      },
      {
        user_id: teacher.id,
        test_id: sat.test.id,
        status: "IN_PROGRESS",
        started_at: "2026-03-01T10:00:00+00:00",
        current_question_number: 1,
        total_score: 1500,
      },
    ]);

    const res = await get(`/organizations/${org.id}/classes/${klass.id}/students`, asOwner());
    expect(res.status).toBe(200);
    expect((await res.json()).students).toEqual([
      {
        user_id: teacher.id,
        email: "teacher@test.com",
        full_name: "Test Teacher",
        enrolled_at: expect.stringContaining("+00:00"),
        // The most recent *completed* attempt; the in-progress 1500 is not counted.
        latest_score: 1300,
        tests_completed: 2,
      },
    ]);

    await cleanupSat();
  });
});

// ---------------------------------------------------------------------------------------------
// TestAssignments
// ---------------------------------------------------------------------------------------------

describe("assignments", () => {
  test("creates one", async () => {
    const sat = await createFullSat(2, 2);
    const org = await createOrg("Assignment Center", "assignment-center");
    await addMember(org.id, owner.id, "owner");
    const klass = await createClass(org.id, "Test Class", owner.id);

    const res = await post(`/organizations/${org.id}/assignments`, {
      ...asOwner(),
      json: {
        title: "Practice Test Assignment",
        description: "Complete this practice test by Friday",
        class_id: klass.id,
        assignment_type: "test",
        test_id: sat.test.id,
        max_attempts: 2,
      },
    });

    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data).toEqual({ id: expect.any(Number), message: "Assignment created" });

    const [row] = await db
      .select()
      .from(schema.assignments)
      .where(eq(schema.assignments.id, data.id));
    expect(row?.created_by_id).toBe(owner.id);
    // The route overrides the model's `is_published=False`.
    expect(row?.is_published).toBe(true);
    expect(row?.allow_late_submission).toBe(true);
    // SQLAlchemy's JSON column writes Python None as the JSON value `null`, not SQL NULL.
    expect(row?.content_ids).toBeNull();

    await cleanupSat();
  });

  test("student_ids get their own rows", async () => {
    const org = await createOrg("Individual Center", "individual-center");
    await addMember(org.id, owner.id, "owner");
    await addMember(org.id, teacher.id, "student");

    const res = await post(`/organizations/${org.id}/assignments`, {
      ...asOwner(),
      json: { title: "For you", assignment_type: "practice", student_ids: [teacher.id] },
    });
    expect(res.status).toBe(201);
    const { id } = await res.json();

    const rows = await db
      .select()
      .from(schema.student_assignments)
      .where(eq(schema.student_assignments.assignment_id, id));
    expect(rows.map((r) => r.student_id)).toEqual([teacher.id]);
  });

  test("lists them for a student in the class", async () => {
    const org = await createOrg("List Assignment Center", "list-assignment-center");
    await addMember(org.id, owner.id, "student");
    const klass = await createClass(org.id, "Test Class");
    await db.insert(schema.class_students).values({
      class_id: klass.id,
      student_id: owner.id,
      enrolled_at: new Date().toISOString(),
      is_active: true,
    });
    const [assignment] = await db
      .insert(schema.assignments)
      .values({
        organization_id: org.id,
        class_id: klass.id,
        title: "Test Assignment",
        assignment_type: "test",
        is_published: true,
        allow_late_submission: true,
        due_date: "2026-12-01T00:00:00+00:00",
      })
      .returning();

    const res = await get(`/organizations/${org.id}/assignments`, asOwner());
    expect(res.status).toBe(200);
    expect((await res.json()).assignments).toEqual([
      {
        id: assignment!.id,
        title: "Test Assignment",
        description: null,
        assignment_type: "test",
        due_date: "2026-12-01T00:00:00+00:00",
        class_id: klass.id,
        submission_status: "not_started",
        grade: null,
      },
    ]);
  });

  test("a student sees nothing they are not assigned, and unpublished never shows", async () => {
    const org = await createOrg("Hidden Center", "hidden-center");
    await addMember(org.id, owner.id, "student");
    const theirs = await createClass(org.id, "Someone else's");
    await db.insert(schema.assignments).values([
      {
        organization_id: org.id,
        class_id: theirs.id,
        title: "Not for me",
        assignment_type: "test",
        is_published: true,
        allow_late_submission: true,
      },
      {
        organization_id: org.id,
        title: "Draft",
        assignment_type: "test",
        is_published: false,
        allow_late_submission: true,
      },
    ]);

    const res = await get(`/organizations/${org.id}/assignments`, asOwner());
    expect((await res.json()).assignments).toEqual([]);

    // A direct StudentAssignment row is the other half of the OR.
    const [direct] = await db
      .insert(schema.assignments)
      .values({
        organization_id: org.id,
        title: "Yours personally",
        assignment_type: "practice",
        is_published: true,
        allow_late_submission: true,
      })
      .returning();
    await db
      .insert(schema.student_assignments)
      .values({ assignment_id: direct!.id, student_id: owner.id });

    const after = await get(`/organizations/${org.id}/assignments`, asOwner());
    expect((await after.json()).assignments.map((a: { title: string }) => a.title)).toEqual([
      "Yours personally",
    ]);
  });

  test("a submission of the caller's replaces the default status and grade", async () => {
    const org = await createOrg("Graded Center", "graded-center");
    await addMember(org.id, owner.id, "owner");
    const [assignment] = await db
      .insert(schema.assignments)
      .values({
        organization_id: org.id,
        title: "Graded",
        assignment_type: "test",
        is_published: true,
        allow_late_submission: true,
      })
      .returning();
    await db.insert(schema.assignment_submissions).values({
      assignment_id: assignment!.id,
      student_id: owner.id,
      status: "graded",
      grade: 88.5,
    });

    const res = await get(`/organizations/${org.id}/assignments`, asOwner());
    const [row] = (await res.json()).assignments;
    expect(row.submission_status).toBe("graded");
    expect(row.grade).toBe(88.5);
  });

  test("?class_id= filters", async () => {
    const org = await createOrg("Filter Center", "filter-center");
    await addMember(org.id, owner.id, "owner");
    const a = await createClass(org.id, "A");
    const b = await createClass(org.id, "B");
    await db.insert(schema.assignments).values([
      { organization_id: org.id, class_id: a.id, title: "In A", assignment_type: "test", is_published: true, allow_late_submission: true },
      { organization_id: org.id, class_id: b.id, title: "In B", assignment_type: "test", is_published: true, allow_late_submission: true },
    ]);

    const res = await get(`/organizations/${org.id}/assignments?class_id=${a.id}`, asOwner());
    expect((await res.json()).assignments.map((x: { title: string }) => x.title)).toEqual(["In A"]);
  });
});

// ---------------------------------------------------------------------------------------------
// TestOrganizationDashboard
// ---------------------------------------------------------------------------------------------

describe("dashboard", () => {
  test("counts members by role, classes, students and attempts", async () => {
    const sat = await createFullSat(2, 2);
    const org = await createOrg("Dashboard Center", "dashboard-center");
    await addMember(org.id, owner.id, "owner");
    await addMember(org.id, teacher.id, "student");
    await createClass(org.id, "A class");
    await db.insert(schema.test_attempts).values([
      {
        user_id: teacher.id,
        test_id: sat.test.id,
        status: "COMPLETED",
        started_at: "2026-01-01T10:00:00+00:00",
        completed_at: "2026-01-01T11:00:00+00:00",
        current_question_number: 1,
        total_score: 1000,
      },
      {
        user_id: teacher.id,
        test_id: sat.test.id,
        status: "COMPLETED",
        started_at: "2026-02-01T10:00:00+00:00",
        completed_at: "2026-02-01T11:00:00+00:00",
        current_question_number: 1,
        total_score: 1400,
      },
    ]);

    const res = await get(`/organizations/${org.id}/dashboard`, asOwner());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      member_counts: { owner: 1, student: 1 },
      class_count: 1,
      student_count: 1,
      tests_completed: 2,
      average_score: 1200,
    });

    await cleanupSat();
  });

  test("no students at all means no average and no count", async () => {
    const org = await createOrg("Empty Center", "empty-center");
    await addMember(org.id, owner.id, "owner");

    const res = await get(`/organizations/${org.id}/dashboard`, asOwner());
    expect(await res.json()).toEqual({
      member_counts: { owner: 1 },
      class_count: 0,
      student_count: 0,
      tests_completed: 0,
      average_score: null,
    });
  });

  test("an average of exactly zero is reported as no average", async () => {
    const sat = await createFullSat(2, 2);
    const org = await createOrg("Zero Center", "zero-center");
    await addMember(org.id, owner.id, "owner");
    await addMember(org.id, teacher.id, "student");
    await db.insert(schema.test_attempts).values({
      user_id: teacher.id,
      test_id: sat.test.id,
      status: "COMPLETED",
      started_at: "2026-01-01T10:00:00+00:00",
      completed_at: "2026-01-01T11:00:00+00:00",
      current_question_number: 1,
      total_score: 0,
    });

    const res = await get(`/organizations/${org.id}/dashboard`, asOwner());
    const data = await res.json();
    // `float(row[1]) if row[1] else None` — one completed attempt, and still no average.
    expect(data.tests_completed).toBe(1);
    expect(data.average_score).toBeNull();

    await cleanupSat();
  });
});

// ---------------------------------------------------------------------------------------------
// The parts of the file the pytest suite never reaches
// ---------------------------------------------------------------------------------------------

describe("guards", () => {
  test("every route is 401 without a token", async () => {
    const org = await createOrg("Locked Center", "locked-center");
    for (const path of [
      "/organizations",
      `/organizations/${org.id}`,
      `/organizations/${org.id}/members`,
      `/organizations/${org.id}/classes`,
      `/organizations/${org.id}/assignments`,
      `/organizations/${org.id}/dashboard`,
    ]) {
      expect((await get(path)).status).toBe(401);
    }
  });

  test("a non-member gets the long wording everywhere except the detail route", async () => {
    const org = await createOrg("Wording Center", "wording-center");
    for (const path of [
      `/organizations/${org.id}/members`,
      `/organizations/${org.id}/classes`,
      `/organizations/${org.id}/assignments`,
      `/organizations/${org.id}/dashboard`,
    ]) {
      const res = await get(path, asOutsider());
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ detail: "Organization not found or not a member" });
    }
  });

  test("a student member is a member, not an admin", async () => {
    const org = await createOrg("Role Center", "role-center");
    await addMember(org.id, owner.id, "student");

    const members = await get(`/organizations/${org.id}/members`, asOwner());
    expect(members.status).toBe(403);
    expect(await members.json()).toEqual({ detail: "Insufficient permissions" });

    expect((await get(`/organizations/${org.id}/dashboard`, asOwner())).status).toBe(403);
    // …but the two membership-only routes answer.
    expect((await get(`/organizations/${org.id}/classes`, asOwner())).status).toBe(200);
    expect((await get(`/organizations/${org.id}/assignments`, asOwner())).status).toBe(200);
  });

  test("a `teacher` member passes the admin gate", async () => {
    const org = await createOrg("Teacher Gate", "teacher-gate");
    await addMember(org.id, teacher.id, "teacher");

    expect((await get(`/organizations/${org.id}/members`, asTeacher())).status).toBe(200);
    expect((await get(`/organizations/${org.id}/dashboard`, asTeacher())).status).toBe(200);

    const created = await post(`/organizations/${org.id}/classes`, {
      ...asTeacher(),
      json: { name: "Teacher's class" },
    });
    expect(created.status).toBe(201);
  });

  test("the class routes never check that the class belongs to the organization", async () => {
    const mine = await createOrg("Mine", "cross-mine");
    const theirs = await createOrg("Theirs", "cross-theirs");
    await addMember(mine.id, owner.id, "owner");
    await addMember(mine.id, teacher.id, "student");
    const theirClass = await createClass(theirs.id, "Their class");

    // Reading another organization's roster, and enrolling into it, both succeed.
    const roster = await get(
      `/organizations/${mine.id}/classes/${theirClass.id}/students`,
      asOwner(),
    );
    expect(roster.status).toBe(200);

    const enrol = await post(
      `/organizations/${mine.id}/classes/${theirClass.id}/students?student_id=${teacher.id}`,
      asOwner(),
    );
    expect(enrol.status).toBe(200);
  });
});

describe("query-string validation", () => {
  test("a required student_id is `missing` with a null input", async () => {
    const org = await createOrg("Missing Center", "missing-center");
    await addMember(org.id, owner.id, "owner");
    const klass = await createClass(org.id, "Test Class");

    const res = await post(`/organizations/${org.id}/classes/${klass.id}/students`, asOwner());
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      detail: [{ type: "missing", loc: ["query", "student_id"], msg: "Field required", input: null }],
    });
  });

  test("a bad path id and a missing query parameter come back together, path first", async () => {
    const res = await post(`/organizations/1/classes/abc/students`, asOwner());
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      detail: [
        {
          type: "int_parsing",
          loc: ["path", "class_id"],
          msg: "Input should be a valid integer, unable to parse string as an integer",
          input: "abc",
        },
        { type: "missing", loc: ["query", "student_id"], msg: "Field required", input: null },
      ],
    });
  });

  test("a non-integer user_id is int_parsing", async () => {
    const org = await createOrg("Parse Center", "parse-center");
    await addMember(org.id, owner.id, "owner");

    const res = await post(`/organizations/${org.id}/members?user_id=abc`, asOwner());
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      detail: [
        {
          type: "int_parsing",
          loc: ["query", "user_id"],
          msg: "Input should be a valid integer, unable to parse string as an integer",
          input: "abc",
        },
      ],
    });
  });

  // The bound check lives inside pydantic-core's int validator, alongside the parse, so the
  // input it reports is the string the client sent — never the integer it just parsed out.
  test("an out-of-range page_size is the bound error, reporting the raw string", async () => {
    const org = await createOrg("Bound Center", "bound-center");
    await addMember(org.id, owner.id, "owner");

    const res = await get(`/organizations/${org.id}/members?page_size=101`, asOwner());
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      detail: [
        {
          type: "less_than_equal",
          loc: ["query", "page_size"],
          msg: "Input should be less than or equal to 100",
          ctx: { le: 100 },
          input: "101",
        },
      ],
    });
  });

  test("neither user_id nor email is a 400, and `?user_id=0` falls through to the email branch", async () => {
    const org = await createOrg("Neither Center", "neither-center");
    await addMember(org.id, owner.id, "owner");

    const neither = await post(`/organizations/${org.id}/members`, asOwner());
    expect(neither.status).toBe(400);
    expect(await neither.json()).toEqual({ detail: "Either user_id or email is required" });

    // `if user_id:` is a truthiness test, so zero is indistinguishable from absent.
    const zero = await post(`/organizations/${org.id}/members?user_id=0`, asOwner());
    expect(zero.status).toBe(400);
    expect(await zero.json()).toEqual({ detail: "Either user_id or email is required" });
  });

  test("an unknown email is a 404", async () => {
    const org = await createOrg("Unknown Center", "unknown-center");
    await addMember(org.id, owner.id, "owner");

    const res = await post(
      `/organizations/${org.id}/members?email=nobody-at-all@test.com`,
      asOwner(),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "User not found" });
  });
});

describe("writes that are only reported, never made", () => {
  test("an over-long role answers 200 and stores nothing", async () => {
    const org = await createOrg("Deferred Member", "deferred-member");
    await addMember(org.id, owner.id, "owner");

    const res = await post(
      `/organizations/${org.id}/members?user_id=${teacher.id}&role=${"x".repeat(60)}`,
      asOwner(),
    );
    // `role` is varchar(50). The insert is flushed at the commit that runs after this body is
    // already on the wire, so the failure has nowhere to go.
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "Member added", user_id: teacher.id });

    const rows = await db
      .select()
      .from(schema.organization_members)
      .where(eq(schema.organization_members.user_id, teacher.id));
    expect(rows).toEqual([]);
  });

  test("enrolling into a class that does not exist answers 200 and stores nothing", async () => {
    const org = await createOrg("Deferred Class", "deferred-class");
    await addMember(org.id, owner.id, "owner");
    await addMember(org.id, teacher.id, "student");

    const res = await post(
      `/organizations/${org.id}/classes/999999999/students?student_id=${teacher.id}`,
      asOwner(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "Student added to class" });

    const rows = await db
      .select()
      .from(schema.class_students)
      .where(eq(schema.class_students.student_id, teacher.id));
    expect(rows).toEqual([]);
  });

  test("a duplicate student_id answers 201 and takes the assignment down with it", async () => {
    const org = await createOrg("Deferred Assignment", "deferred-assignment");
    await addMember(org.id, owner.id, "owner");

    const res = await post(`/organizations/${org.id}/assignments`, {
      ...asOwner(),
      json: {
        title: "Doomed",
        assignment_type: "practice",
        student_ids: [teacher.id, teacher.id],
      },
    });
    // `uq_assignment_student` is checked at the commit, which rolls back the assignment too —
    // so the id in this body points at a row that was never kept.
    expect(res.status).toBe(201);
    const { id } = await res.json();

    const rows = await db.select().from(schema.assignments).where(eq(schema.assignments.id, id));
    expect(rows).toEqual([]);
  });

  test("an over-long schedule is the plain-text 500, because that write is flushed in-handler", async () => {
    const org = await createOrg("Overflow Center", "overflow-center");
    await addMember(org.id, owner.id, "owner");

    const res = await post(`/organizations/${org.id}/classes`, {
      ...asOwner(),
      json: { name: "Too long", schedule: "x".repeat(300) },
    });
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe("Internal Server Error");
  });

  test("an over-long assignment_type is the same 500", async () => {
    const org = await createOrg("Type Overflow", "type-overflow");
    await addMember(org.id, owner.id, "owner");

    const res = await post(`/organizations/${org.id}/assignments`, {
      ...asOwner(),
      json: { title: "Too long", assignment_type: "y".repeat(60) },
    });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("Internal Server Error");
  });
});

/**
 * Port of backend/app/api/v1/endpoints/counselor.py — the student-facing slice.
 *
 * Two routes: the one that puts a student into a head counselor's class by its join code, and
 * the one the classes page reads back. The head-counselor half of the file — classes,
 * students, leaderboard — follows in its own phase.
 *
 * Python behaviours reproduced deliberately rather than "fixed":
 *   - Both routes are declared `-> dict` with no `response_model`, so the dict literal is what
 *     reaches the wire: keys in the order they are spelled, and `joined_at` rendered by
 *     `jsonable_encoder` as Python's own `isoformat()` — `+00:00`, not Pydantic's `Z`.
 *   - `my-class` answers `null` with a 200, not a 404, when the student is in no class.
 *   - Its query has no ORDER BY and takes `.first()`, so a student who has joined two active
 *     classes sees whichever one Postgres returns first. The port pins that to the membership
 *     id, which is the order the rows were written.
 *   - The four failures are ordered: not a student, then no such class, then no subscription,
 *     then already a member. A teacher with a bad code is told about the role, not the code.
 *   - Only the joining student's own role is checked. An admin cannot join a class either.
 *   - The messages are Uzbek and are part of the contract; they are copied byte for byte.
 */
import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import {
  ClassCreate,
  ClassUpdate,
  JoinClassRequest,
  LeaderboardSortQuery,
  WeeklyQuery,
  type ClassResponse,
  type CounselorLeaderboardEntry,
  type JoinClassResult,
  type MyCounselorClassOut,
  type StudentStat,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { badRequest, forbidden, notFound, serverError } from "../../lib/errors";
import { iso, pyIsoformat } from "../../lib/serialize";
import { pathInt, validate } from "../../lib/validation";
import { activeUser, getUser, headCounselorUser, type AuthEnv } from "../../middleware/auth";
import { classScope, weeklyRating } from "../analytics/weekly";
// The class/roster reads are shared verbatim with the admin "Head Counselors" section.
import {
  classRoster,
  classSummaries,
  listClassRows,
  ownedClass,
  productivity,
  subActive,
} from "./stats";

const { counselor_class_members, counselor_classes, student_analytics, subscriptions, users } =
  schema;

export const counselorRoutes = new Hono<AuthEnv>();

/** POST /counselor/join — join a head counselor's class by its code. */
counselorRoutes.post("/join", activeUser, validate("json", JoinClassRequest), async (c) => {
  const me = getUser(c);
  if (me.role !== "STUDENT") throw forbidden("Faqat talabalar sinf qo'shila oladi");

  const code = c.req.valid("json").join_code.trim().toUpperCase();
  const [cls] = await db
    .select()
    .from(counselor_classes)
    .where(and(eq(counselor_classes.join_code, code), eq(counselor_classes.is_active, true)))
    .limit(1);
  if (!cls) throw notFound("Sinf topilmadi yoki noto'g'ri kod");

  const now = new Date();
  const [sub] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.user_id, me.id))
    .limit(1);
  if (!subActive(sub, now)) {
    throw forbidden("Sinf qo'shilish uchun faol obuna talab qilinadi");
  }

  const [existing] = await db
    .select({ id: counselor_class_members.id })
    .from(counselor_class_members)
    .where(
      and(
        eq(counselor_class_members.class_id, cls.id),
        eq(counselor_class_members.student_id, me.id),
      ),
    )
    .limit(1);
  if (existing) throw badRequest("Siz allaqachon bu sinfda ro'yxatdan o'tgansiz");

  await db.insert(counselor_class_members).values({
    class_id: cls.id,
    student_id: me.id,
    joined_at: now.toISOString(),
  });

  const body: JoinClassResult = {
    message: "Sinfga muvaffaqiyatli qo'shildingiz",
    class_name: cls.name,
  };
  return c.json(body, 201);
});

/** GET /counselor/my-class — the active class this student belongs to, or `null`. */
counselorRoutes.get("/my-class", activeUser, async (c) => {
  const me = getUser(c);
  const [row] = await db
    .select({
      joined_at: counselor_class_members.joined_at,
      cls: counselor_classes,
      counselor_name: users.full_name,
      counselor_email: users.email,
    })
    .from(counselor_class_members)
    .innerJoin(
      counselor_classes,
      eq(counselor_classes.id, counselor_class_members.class_id),
    )
    .innerJoin(users, eq(users.id, counselor_classes.counselor_id))
    .where(
      and(
        eq(counselor_class_members.student_id, me.id),
        eq(counselor_classes.is_active, true),
      ),
    )
    .orderBy(counselor_class_members.id)
    .limit(1);

  if (!row) return c.json(null);

  const body: MyCounselorClassOut = {
    class_id: row.cls.id,
    class_name: row.cls.name,
    description: row.cls.description,
    join_code: row.cls.join_code,
    counselor_name: row.counselor_name,
    counselor_email: row.counselor_email,
    joined_at: pyIsoformat(row.joined_at),
  };
  return c.json(body);
});

// ── The head-counselor half ───────────────────────────────────────────────────
//
// Six routes behind `HeadCounselorUser`, which is `require_roles(HEAD_COUNSELOR, ADMIN)` —
// an admin can drive the whole portal, but only over classes whose `counselor_id` is their
// own, because every lookup filters on it. A class belonging to someone else is therefore
// "not found", never "forbidden", for admins too.
//
// Python behaviours reproduced deliberately rather than "fixed":
//   - The two ways of asking "is this subscription active?" disagree by one instant.
//     `_sub_active` (counselor.py:31-38) rejects only `expires_at < now`, so a subscription
//     expiring exactly now is still active; the SQL count on `GET /classes`
//     (counselor.py:148) requires `expires_at > now`, so the same subscription is not
//     counted. Both are kept as they are.
//   - That same count is written as a LEFT JOIN and then filtered on `plan != 'FREE'`, which
//     is NULL for a student with no subscription row — so the filter drops them and the
//     outer join behaves like an inner one. Written here as the inner join it actually is.
//   - `PATCH /classes/{id}` answers `active_member_count: 0` unconditionally
//     (counselor.py:232). It is not a count; it is the literal zero.
//   - The same route applies a field only `if ... is not None`, so `{"description": null}`
//     changes nothing. A description cannot be cleared through this API.
//   - `DELETE /classes/{id}` is a soft delete: `is_active = false`, 204, rows kept. The
//     members stay, and `GET /classes/{id}/students` keeps answering for the dead class —
//     only the list route filters on `is_active`.
//   - `GET /classes/{id}/students` sorts in SQL by `joined_at DESC` and then re-sorts in
//     Python by `productivity_score`. Python's sort is stable, and so is JavaScript's, so
//     students on the same score stay in newest-first order.
//   - `GET /classes/{id}/leaderboard` has no ORDER BY at all (counselor.py:324-330); its
//     only order comes from the stable sort that follows. Ties therefore fall back to
//     whatever Postgres handed back. The port asks the same question with the same join
//     order so the same plan answers it.
//   - `rank` is `i + 1` over the sorted list — a row number, not a competition rank.
//   - `latest_score or 400` inside the productivity blend treats a stored 0 as "no score",
//     and `round()` is banker's, so an exact `.5` ties toward the even number.

const NO_CONTENT = { "content-type": "application/json" } as const;

/** `_gen_join_code` — eight characters of `secrets.choice(ascii_uppercase + digits)`. */
function genJoinCode(length = 8): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const buf = new Uint8Array(length);
  crypto.getRandomValues(buf);
  let out = "";
  for (const b of buf) out += alphabet[b % alphabet.length];
  return out;
}

/** GET /counselor/classes — the counselor's own live classes, newest first. */
counselorRoutes.get("/classes", headCounselorUser, async (c) => {
  const me = getUser(c);
  const body: ClassResponse[] = await classSummaries(await listClassRows(me.id));
  return c.json(body);
});

/**
 * POST /counselor/classes — open a class and mint its join code.
 *
 * Ten attempts at a unique code, then a 500. The loop variable leaks out of the Python `for`
 * and is what the INSERT uses; the shape below makes that value explicit instead of relying
 * on the leak.
 */
counselorRoutes.post("/classes", headCounselorUser, validate("json", ClassCreate), async (c) => {
  const me = getUser(c);
  const data = c.req.valid("json");

  let code: string | null = null;
  for (let i = 0; i < 10; i++) {
    const candidate = genJoinCode();
    const [taken] = await db
      .select({ id: counselor_classes.id })
      .from(counselor_classes)
      .where(eq(counselor_classes.join_code, candidate))
      .limit(1);
    if (!taken) {
      code = candidate;
      break;
    }
  }
  if (code === null) throw serverError("Could not generate unique join code");

  const [cls] = await db
    .insert(counselor_classes)
    .values({
      counselor_id: me.id,
      name: data.name,
      description: data.description,
      join_code: code,
      is_active: true,
    })
    .returning();

  const body: ClassResponse = {
    id: cls!.id,
    name: cls!.name,
    description: cls!.description,
    join_code: cls!.join_code,
    is_active: cls!.is_active,
    member_count: 0,
    active_member_count: 0,
    // A class one statement old has no members, so no member has a score.
    avg_latest_score: null,
    total_tests_taken: 0,
    created_at: iso(cls!.created_at)!,
  };
  return c.json(body, 201);
});

/** PATCH /counselor/classes/{class_id} — rename or re-describe a class. */
counselorRoutes.patch(
  "/classes/:class_id",
  headCounselorUser,
  validate("json", ClassUpdate),
  async (c) => {
    const me = getUser(c);
    const classId = pathInt(c, "class_id");
    const data = c.req.valid("json");
    let cls = await ownedClass(classId, me.id);

    const patch: { name?: string; description?: string } = {};
    if (data.name !== null) patch.name = data.name;
    if (data.description !== null) patch.description = data.description;

    // SQLAlchemy emits no UPDATE when nothing was assigned, so `updated_at` — which nothing
    // on the wire shows — only moves when a field really changed.
    if (Object.keys(patch).length > 0) {
      const [updated] = await db
        .update(counselor_classes)
        .set({ ...patch, updated_at: new Date().toISOString() })
        .where(eq(counselor_classes.id, cls.id))
        .returning();
      cls = updated!;
    }

    // The Python hardcoded `active_member_count: 0` here — a documented bug, not a
    // behaviour: the same class reports its real active count one route over. The edit
    // dialog patches its card from this response, so a zero would blank a live number.
    const [body] = await classSummaries([cls]);
    return c.json(body!);
  },
);

/** DELETE /counselor/classes/{class_id} — a soft delete; the members and the code survive. */
counselorRoutes.delete("/classes/:class_id", headCounselorUser, async (c) => {
  const me = getUser(c);
  const classId = pathInt(c, "class_id");
  const cls = await ownedClass(classId, me.id);

  await db
    .update(counselor_classes)
    .set({ is_active: false, updated_at: new Date().toISOString() })
    .where(eq(counselor_classes.id, cls.id));

  return c.body(null, 204, NO_CONTENT);
});

/** GET /counselor/classes/{class_id}/weekly — the class's weekly rating, as for a teacher group. */
counselorRoutes.get("/classes/:class_id/weekly", headCounselorUser, validate("query", WeeklyQuery), async (c) => {
  const me = getUser(c);
  const classId = pathInt(c, "class_id");
  const cls = await ownedClass(classId, me.id);
  return c.json(await weeklyRating(await classScope(cls), c.req.valid("query")));
});

/** GET /counselor/classes/{class_id}/students — the class roster with each student's stats. */
counselorRoutes.get("/classes/:class_id/students", headCounselorUser, async (c) => {
  const me = getUser(c);
  const classId = pathInt(c, "class_id");
  await ownedClass(classId, me.id);

  const body: StudentStat[] = await classRoster(classId);
  return c.json(body);
});

/** GET /counselor/classes/{class_id}/leaderboard — the same roster, ranked four ways. */
counselorRoutes.get(
  "/classes/:class_id/leaderboard",
  headCounselorUser,
  validate("query", LeaderboardSortQuery),
  async (c) => {
    const me = getUser(c);
    const classId = pathInt(c, "class_id");
    const { sort_by } = c.req.valid("query");
    await ownedClass(classId, me.id);

    const now = new Date();
    // No ORDER BY, and the FROM is `users` with the membership joined onto it — the shape
    // SQLAlchemy builds from `select(User, …).join(CounselorClassMember, …)`.
    const rows = await db
      .select({ user: users, sub: subscriptions, sa: student_analytics })
      .from(users)
      .innerJoin(counselor_class_members, eq(counselor_class_members.student_id, users.id))
      .leftJoin(subscriptions, eq(subscriptions.user_id, users.id))
      .leftJoin(student_analytics, eq(student_analytics.user_id, users.id))
      .where(eq(counselor_class_members.class_id, classId));

    const entries = rows.map(({ user, sub, sa }) => ({
      user,
      sub,
      sa,
      productivity_score: productivity(sa),
      subscription_active: subActive(sub ?? undefined, now),
    }));

    // Each branch reads one column with `or 0`, so a NULL score and a stored zero sort alike.
    type Entry = (typeof entries)[number];
    const key: (e: Entry) => number =
      sort_by === "score"
        ? (e) => (e.sa ? e.sa.latest_score || 0 : 0)
        : sort_by === "tests"
          ? (e) => (e.sa ? e.sa.total_tests_taken || 0 : 0)
          : sort_by === "streak"
            ? (e) => (e.sa ? e.sa.current_streak_days || 0 : 0)
            : (e) => e.productivity_score;
    entries.sort((a, b) => key(b) - key(a));

    const body: CounselorLeaderboardEntry[] = entries.map((e, i) => ({
      rank: i + 1,
      student_id: e.user.id,
      full_name: e.user.full_name,
      avatar_url: e.user.avatar_url,
      tests_taken: e.sa ? e.sa.total_tests_taken : 0,
      latest_score: e.sa ? e.sa.latest_score : null,
      average_score: e.sa ? e.sa.average_score : null,
      current_streak: e.sa ? e.sa.current_streak_days : 0,
      study_time_minutes: e.sa ? e.sa.total_study_time_minutes : 0,
      productivity_score: e.productivity_score,
      subscription_active: e.subscription_active,
    }));
    return c.json(body);
  },
);

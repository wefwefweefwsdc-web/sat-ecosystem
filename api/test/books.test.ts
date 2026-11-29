/**
 * There is no backend/tests/test_books.py, so this suite is written against the Python source
 * and against the running FastAPI, which was probed for every edge case it asserts: the
 * easy→medium→hard lock chain, the admin's unfiltered-but-never-completed view, the four
 * hand-built dict responses and their key orders, the 200 `{"ok": true}` on complete, and the
 * pool endpoints' complete absence of checks.
 *
 * Fixture rows carry a `[bun-test]` marker in the course (and helper test) title so cleanup can
 * find them again; chapters, units, lessons, completions and pool rows cascade from the course.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import {
  authHeaders,
  cleanup,
  del,
  get,
  patch,
  post,
  testAdmin,
  testStudent,
  tokenFor,
  type DbUser,
} from "./helpers";

const MARK = "[bun-test]";

let adminToken: string;
let studentToken: string;
let admin_: DbUser;
let student: DbUser;

const admin = () => ({ headers: authHeaders(adminToken) });
const asStudent = () => ({ headers: authHeaders(studentToken) });

const now = () => new Date().toISOString();

async function cleanupBooks() {
  await db.delete(schema.courses).where(like(schema.courses.title, `%${MARK}`));
  await db.delete(schema.tests).where(like(schema.tests.title, `%${MARK}`));
}

// ---------------------------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------------------------

async function createCourse(
  title: string,
  overrides: Partial<typeof schema.courses.$inferInsert> = {},
) {
  const stamp = now();
  const [course] = await db
    .insert(schema.courses)
    .values({
      title: `${title} ${MARK}`,
      description: "A fixture book",
      order_index: 0,
      is_published: true,
      is_book_course: true,
      created_at: stamp,
      updated_at: stamp,
      ...overrides,
    })
    .returning();
  return course!;
}

async function createChapter(courseId: number, title: string, order: number) {
  const stamp = now();
  const [topic] = await db
    .insert(schema.course_topics)
    .values({
      course_id: courseId,
      title,
      description: `${title} description`,
      order_index: order,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  return topic!;
}

async function createUnit(topicId: number, title: string, order: number) {
  const stamp = now();
  const [unit] = await db
    .insert(schema.book_units)
    .values({
      topic_id: topicId,
      title,
      description: null,
      order_index: order,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  return unit!;
}

async function createLesson(
  unitId: number,
  title: string,
  difficulty: string,
  order: number,
  isPublished = true,
) {
  const stamp = now();
  const [lesson] = await db
    .insert(schema.book_lessons)
    .values({
      unit_id: unitId,
      title,
      difficulty,
      video_url: null,
      text_content: `Body of ${title}`,
      task_json: null,
      order_index: order,
      is_published: isPublished,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  return lesson!;
}

/** Three real `questions` rows, for the pool endpoints' foreign key. */
async function createQuestions(count: number) {
  const stamp = now();
  const [t] = await db
    .insert(schema.tests)
    .values({
      title: `Book pool fixture ${MARK}`,
      test_type: "FULL_TEST",
      is_published: false,
      is_premium: false,
      order_index: 0,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  const [mod] = await db
    .insert(schema.test_modules)
    .values({
      test_id: t!.id,
      section: "MATH",
      module: "MODULE_1",
      difficulty: "STANDARD",
      time_limit_minutes: 35,
      order_index: 0,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  return db
    .insert(schema.questions)
    .values(
      Array.from({ length: count }, (_, i) => ({
        module_id: mod!.id,
        question_number: i + 1,
        question_text: "If 2x + 5 = 13, what is x?",
        question_type: "MULTIPLE_CHOICE_MATH" as const,
        options: [
          { id: "A", text: "3", image_url: null },
          { id: "B", text: "4", image_url: null },
        ],
        correct_answer: ["B"],
        difficulty: "MEDIUM" as const,
        domain: "ALGEBRA" as const,
        times_answered: 0,
        times_correct: 0,
        created_at: stamp,
        updated_at: stamp,
      })),
    )
    .returning();
}

/**
 * The book every test starts from:
 *
 *   Chapter One  ├── Unit A — easy1, easy2, medium1, hard1, plus one unpublished draft
 *                └── Unit B — no lessons at all
 *   Chapter Two  └── no units
 */
interface Fixture {
  course: typeof schema.courses.$inferSelect;
  chapterOne: typeof schema.course_topics.$inferSelect;
  chapterTwo: typeof schema.course_topics.$inferSelect;
  unitA: typeof schema.book_units.$inferSelect;
  unitB: typeof schema.book_units.$inferSelect;
  easy1: typeof schema.book_lessons.$inferSelect;
  easy2: typeof schema.book_lessons.$inferSelect;
  medium1: typeof schema.book_lessons.$inferSelect;
  hard1: typeof schema.book_lessons.$inferSelect;
  draft: typeof schema.book_lessons.$inferSelect;
}

async function createBook(): Promise<Fixture> {
  const course = await createCourse("Algebra Book");
  const chapterOne = await createChapter(course.id, "Chapter One", 0);
  const chapterTwo = await createChapter(course.id, "Chapter Two", 1);
  const unitA = await createUnit(chapterOne.id, "Unit A", 0);
  const unitB = await createUnit(chapterOne.id, "Unit B", 1);
  return {
    course,
    chapterOne,
    chapterTwo,
    unitA,
    unitB,
    easy1: await createLesson(unitA.id, "Easy One", "easy", 0),
    easy2: await createLesson(unitA.id, "Easy Two", "easy", 1),
    medium1: await createLesson(unitA.id, "Medium One", "medium", 2),
    hard1: await createLesson(unitA.id, "Hard One", "hard", 3),
    draft: await createLesson(unitA.id, "Draft", "easy", 4, false),
  };
}

async function markComplete(userId: number, lessonId: number) {
  await db
    .insert(schema.book_lesson_completions)
    .values({ user_id: userId, lesson_id: lessonId });
}

beforeEach(async () => {
  await cleanup();
  await cleanupBooks();
  admin_ = await testAdmin();
  adminToken = await tokenFor(admin_);
  student = await testStudent();
  studentToken = await tokenFor(student);
});

afterAll(async () => {
  await cleanup();
  await cleanupBooks();
});

/** The fixture rows out of a list that also holds this machine's real books. */
const mine = (rows: any[]): any[] => rows.filter((r) => r.title.includes(MARK));

// ---------------------------------------------------------------------------------------------
// GET /books
// ---------------------------------------------------------------------------------------------

describe("GET /books", () => {
  test("requires a token", async () => {
    const res = await get("/books");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ detail: "Not authenticated" });
  });

  test("a student sees published book courses only", async () => {
    const book = await createBook();
    await createCourse("Hidden Book", { is_published: false });
    await createCourse("Ordinary Course", { is_book_course: false });

    const res = await get("/books", asStudent());
    expect(res.status).toBe(200);
    const rows = mine(await res.json());
    expect(rows.map((r: { title: string }) => r.title)).toEqual([
      `Algebra Book ${MARK}`,
    ]);
    expect(rows[0]).toEqual({
      id: book.course.id,
      title: `Algebra Book ${MARK}`,
      description: "A fixture book",
      cover_color: "#4F46E5",
      cover_image_url: null,
      order_index: 0,
      is_published: true,
      coming_soon: false,
      chapter_count: 2,
    });
    expect(Object.keys(rows[0])).toEqual([
      "id",
      "title",
      "description",
      "cover_color",
      "cover_image_url",
      "order_index",
      "is_published",
      "coming_soon",
      "chapter_count",
    ]);
  });

  test("an admin also sees the unpublished ones", async () => {
    await createBook();
    await createCourse("Hidden Book", { is_published: false });

    const rows = mine(await (await get("/books", admin())).json());
    expect(rows.map((r: { title: string }) => r.title).sort()).toEqual([
      `Algebra Book ${MARK}`,
      `Hidden Book ${MARK}`,
    ]);
  });

  test("a book with no chapters counts zero", async () => {
    await createCourse("Empty Book");
    const rows = mine(await (await get("/books", asStudent())).json());
    expect(rows[0].chapter_count).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// GET /books/{course_id}
// ---------------------------------------------------------------------------------------------

describe("GET /books/{course_id}", () => {
  test("404 for a course that is not a book", async () => {
    const course = await createCourse("Ordinary Course", {
      is_book_course: false,
    });
    const res = await get(`/books/${course.id}`, asStudent());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Book not found" });
  });

  test("404 for an unknown id", async () => {
    const res = await get("/books/99999999", asStudent());
    expect(res.status).toBe(404);
  });

  test("422 for a non-integer id", async () => {
    const res = await get("/books/abc", asStudent());
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      detail: [
        {
          type: "int_parsing",
          loc: ["path", "course_id"],
          msg: "Input should be a valid integer, unable to parse string as an integer",
          input: "abc",
        },
      ],
    });
  });

  test("a fresh student sees easy unlocked and the rest locked", async () => {
    const f = await createBook();
    const res = await get(`/books/${f.course.id}`, asStudent());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(Object.keys(body)).toEqual([
      "id",
      "title",
      "description",
      "cover_color",
      "cover_image_url",
      "order_index",
      "is_published",
      "coming_soon",
      "chapters",
      "total_units",
      "completed_units",
    ]);
    expect(body.total_units).toBe(2);
    expect(body.completed_units).toBe(0);
    expect(body.chapters.map((ch: { title: string }) => ch.title)).toEqual([
      "Chapter One",
      "Chapter Two",
    ]);
    expect(Object.keys(body.chapters[0])).toEqual([
      "id",
      "course_id",
      "title",
      "description",
      "order_index",
      "units",
    ]);

    const [unitA, unitB] = body.chapters[0].units;
    expect(body.chapters[1].units).toEqual([]);
    expect(Object.keys(unitA)).toEqual([
      "id",
      "topic_id",
      "title",
      "description",
      "order_index",
      "lessons",
      "pool_count",
      "completed_lessons",
      "total_lessons",
    ]);
    expect(unitB).toMatchObject({
      lessons: [],
      pool_count: 0,
      completed_lessons: 0,
      total_lessons: 0,
    });

    // The unpublished draft is invisible, so four lessons — not five.
    expect(unitA.total_lessons).toBe(4);
    expect(unitA.completed_lessons).toBe(0);
    expect(
      unitA.lessons.map(
        (l: { title: string; is_locked: boolean; is_completed: boolean }) => [
          l.title,
          l.is_locked,
          l.is_completed,
        ],
      ),
    ).toEqual([
      ["Easy One", false, false],
      ["Easy Two", false, false],
      ["Medium One", true, false],
      ["Hard One", true, false],
    ]);
    expect(Object.keys(unitA.lessons[0])).toEqual([
      "id",
      "unit_id",
      "title",
      "difficulty",
      "video_url",
      "text_content",
      "task_json",
      "order_index",
      "is_published",
      "is_completed",
      "is_locked",
    ]);
  });

  test("finishing the easy lessons unlocks medium but not hard", async () => {
    const f = await createBook();
    await markComplete(student.id, f.easy1.id);
    await markComplete(student.id, f.easy2.id);

    const body = await (await get(`/books/${f.course.id}`, asStudent())).json();
    const unitA = body.chapters[0].units[0];
    expect(
      unitA.lessons.map(
        (l: { title: string; is_locked: boolean; is_completed: boolean }) => [
          l.title,
          l.is_locked,
          l.is_completed,
        ],
      ),
    ).toEqual([
      ["Easy One", false, true],
      ["Easy Two", false, true],
      ["Medium One", false, false],
      ["Hard One", true, false],
    ]);
    expect(unitA.completed_lessons).toBe(2);
    expect(body.completed_units).toBe(0);
  });

  test("a fully finished unit counts as a completed unit", async () => {
    const f = await createBook();
    for (const l of [f.easy1, f.easy2, f.medium1, f.hard1]) {
      await markComplete(student.id, l.id);
    }
    const body = await (await get(`/books/${f.course.id}`, asStudent())).json();
    expect(body.total_units).toBe(2);
    // Unit B has no lessons, and `unit_total > 0` keeps it out of the tally.
    expect(body.completed_units).toBe(1);
  });

  test("a unit with no easy lessons has its medium lessons unlocked at once", async () => {
    const course = await createCourse("Medium Only");
    const chapter = await createChapter(course.id, "Only Chapter", 0);
    const unit = await createUnit(chapter.id, "Only Unit", 0);
    await createLesson(unit.id, "Medium", "medium", 0);
    await createLesson(unit.id, "Hard", "hard", 1);

    const body = await (await get(`/books/${course.id}`, asStudent())).json();
    const lessons = body.chapters[0].units[0].lessons;
    // `all([])` is True, so easy_done holds — but medium is unfinished, so hard stays locked.
    expect(lessons.map((l: { is_locked: boolean }) => l.is_locked)).toEqual([
      false,
      true,
    ]);
  });

  test("an admin sees the draft, nothing locked, and nothing completed", async () => {
    const f = await createBook();
    await markComplete(admin_.id, f.easy1.id);

    const body = await (await get(`/books/${f.course.id}`, admin())).json();
    const unitA = body.chapters[0].units[0];
    expect(unitA.total_lessons).toBe(5);
    expect(unitA.completed_lessons).toBe(0);
    expect(
      unitA.lessons.map(
        (l: { title: string; is_locked: boolean; is_completed: boolean }) => [
          l.title,
          l.is_locked,
          l.is_completed,
        ],
      ),
    ).toEqual([
      ["Easy One", false, false],
      ["Easy Two", false, false],
      ["Medium One", false, false],
      ["Hard One", false, false],
      ["Draft", false, false],
    ]);
  });

  test("pool_count counts the unit's pool rows", async () => {
    const f = await createBook();
    const questions = await createQuestions(3);
    await db.insert(schema.book_unit_pool).values(
      questions.map((q, i) => ({
        unit_id: f.unitA.id,
        question_id: q.id,
        order_index: i,
      })),
    );
    const body = await (await get(`/books/${f.course.id}`, asStudent())).json();
    expect(body.chapters[0].units[0].pool_count).toBe(3);
    expect(body.chapters[0].units[1].pool_count).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// POST .../complete
// ---------------------------------------------------------------------------------------------

describe("POST .../lessons/{lesson_id}/complete", () => {
  const url = (f: Fixture, lessonId: number) =>
    `/books/${f.course.id}/chapters/${f.chapterOne.id}/units/${f.unitA.id}/lessons/${lessonId}/complete`;

  test("answers 200 {ok: true} and is idempotent", async () => {
    const f = await createBook();
    const first = await post(url(f, f.easy1.id), asStudent());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });

    const second = await post(url(f, f.easy1.id), asStudent());
    expect(second.status).toBe(200);

    const rows = await db
      .select()
      .from(schema.book_lesson_completions)
      .where(eq(schema.book_lesson_completions.lesson_id, f.easy1.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.user_id).toBe(student.id);
  });

  test("an unpublished lesson can still be completed", async () => {
    const f = await createBook();
    const res = await post(url(f, f.draft.id), asStudent());
    expect(res.status).toBe(200);
  });

  test("404 when the chapter in the path is the wrong one", async () => {
    const f = await createBook();
    const res = await post(
      `/books/${f.course.id}/chapters/${f.chapterTwo.id}/units/${f.unitA.id}/lessons/${f.easy1.id}/complete`,
      asStudent(),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Lesson not found" });
  });

  test("404 when the lesson belongs to another unit", async () => {
    const f = await createBook();
    const res = await post(
      `/books/${f.course.id}/chapters/${f.chapterOne.id}/units/${f.unitB.id}/lessons/${f.easy1.id}/complete`,
      asStudent(),
    );
    expect(res.status).toBe(404);
  });

  test("every non-integer path segment is reported at once", async () => {
    const f = await createBook();
    const res = await post(
      `/books/abc/chapters/${f.chapterOne.id}/units/zz/lessons/${f.easy1.id}/complete`,
      asStudent(),
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.detail.map((d: { loc: string[] }) => d.loc)).toEqual([
      ["path", "course_id"],
      ["path", "unit_id"],
    ]);
    expect(body.detail[0].input).toBe("abc");
    expect(body.detail[1].input).toBe("zz");
  });

  test("401 without a token", async () => {
    const f = await createBook();
    expect((await post(url(f, f.easy1.id))).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------------------------
// Admin — chapters
// ---------------------------------------------------------------------------------------------

describe("chapters", () => {
  test("POST creates one and answers with its dict", async () => {
    const f = await createBook();
    const res = await post(`/books/${f.course.id}/chapters`, {
      ...admin(),
      json: { title: "Chapter Three", order_index: 2 },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(Object.keys(body)).toEqual([
      "id",
      "title",
      "course_id",
      "order_index",
    ]);
    expect(body).toMatchObject({
      title: "Chapter Three",
      course_id: f.course.id,
      order_index: 2,
    });

    const stored = await db.query.course_topics.findFirst({
      where: eq(schema.course_topics.id, body.id),
    });
    expect(stored!.description).toBeNull();
  });

  test("POST defaults order_index to 0", async () => {
    const f = await createBook();
    const body = await (
      await post(`/books/${f.course.id}/chapters`, {
        ...admin(),
        json: { title: "Chapter Three" },
      })
    ).json();
    expect(body.order_index).toBe(0);
  });

  test("POST 404 on a course that is not a book", async () => {
    const course = await createCourse("Ordinary", { is_book_course: false });
    const res = await post(`/books/${course.id}/chapters`, {
      ...admin(),
      json: { title: "Nope" },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Book not found" });
  });

  test("POST 403 for a student", async () => {
    const f = await createBook();
    const res = await post(`/books/${f.course.id}/chapters`, {
      ...asStudent(),
      json: { title: "Nope" },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "Insufficient permissions" });
  });

  test("POST 422 without a title", async () => {
    const f = await createBook();
    const res = await post(`/books/${f.course.id}/chapters`, {
      ...admin(),
      json: {},
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      detail: [
        {
          type: "missing",
          loc: ["body", "title"],
          msg: "Field required",
          input: {},
        },
      ],
    });
  });

  test("PATCH updates and answers without course_id", async () => {
    const f = await createBook();
    const res = await patch(
      `/books/${f.course.id}/chapters/${f.chapterOne.id}`,
      { ...admin(), json: { title: "Renamed", order_index: 7 } },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["id", "title", "order_index"]);
    expect(body).toEqual({
      id: f.chapterOne.id,
      title: "Renamed",
      order_index: 7,
    });
  });

  test("PATCH with nothing but nulls changes nothing", async () => {
    const f = await createBook();
    const body = await (
      await patch(`/books/${f.course.id}/chapters/${f.chapterOne.id}`, {
        ...admin(),
        json: { title: null, description: null, order_index: null },
      })
    ).json();
    expect(body).toEqual({
      id: f.chapterOne.id,
      title: "Chapter One",
      order_index: 0,
    });
    const stored = await db.query.course_topics.findFirst({
      where: eq(schema.course_topics.id, f.chapterOne.id),
    });
    expect(stored!.description).toBe("Chapter One description");
  });

  test("PATCH 404 when the chapter belongs to another course", async () => {
    const f = await createBook();
    const other = await createCourse("Other Book");
    const res = await patch(`/books/${other.id}/chapters/${f.chapterOne.id}`, {
      ...admin(),
      json: { title: "Nope" },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Chapter not found" });
  });

  test("DELETE answers 204 with a JSON content type and cascades", async () => {
    const f = await createBook();
    const res = await del(
      `/books/${f.course.id}/chapters/${f.chapterOne.id}`,
      admin(),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.text()).toBe("");

    const units = await db
      .select()
      .from(schema.book_units)
      .where(eq(schema.book_units.topic_id, f.chapterOne.id));
    expect(units).toHaveLength(0);

    const again = await del(
      `/books/${f.course.id}/chapters/${f.chapterOne.id}`,
      admin(),
    );
    expect(again.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------
// Admin — units
// ---------------------------------------------------------------------------------------------

describe("units", () => {
  test("POST creates one, with description last in the dict", async () => {
    const f = await createBook();
    const res = await post(
      `/books/${f.course.id}/chapters/${f.chapterOne.id}/units`,
      {
        ...admin(),
        json: { title: "Unit C", description: "third", order_index: 2 },
      },
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(Object.keys(body)).toEqual([
      "id",
      "topic_id",
      "title",
      "order_index",
      "description",
    ]);
    expect(body).toMatchObject({
      topic_id: f.chapterOne.id,
      title: "Unit C",
      order_index: 2,
      description: "third",
    });
  });

  test("POST 404 for an unknown chapter", async () => {
    const f = await createBook();
    const res = await post(`/books/${f.course.id}/chapters/99999999/units`, {
      ...admin(),
      json: { title: "Nope" },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Chapter not found" });
  });

  test("PATCH ignores the course_id in the path", async () => {
    const f = await createBook();
    const other = await createCourse("Other Book");
    const res = await patch(
      `/books/${other.id}/chapters/${f.chapterOne.id}/units/${f.unitA.id}`,
      { ...admin(), json: { title: "Unit A renamed", description: "now set" } },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    // `description` is changed but never echoed back.
    expect(Object.keys(body)).toEqual(["id", "title", "order_index"]);
    expect(body).toEqual({
      id: f.unitA.id,
      title: "Unit A renamed",
      order_index: 0,
    });
    const stored = await db.query.book_units.findFirst({
      where: eq(schema.book_units.id, f.unitA.id),
    });
    expect(stored!.description).toBe("now set");
  });

  test("PATCH 404 when the unit is in another chapter", async () => {
    const f = await createBook();
    const res = await patch(
      `/books/${f.course.id}/chapters/${f.chapterTwo.id}/units/${f.unitA.id}`,
      { ...admin(), json: { title: "Nope" } },
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Unit not found" });
  });

  test("DELETE answers 204 and then 404", async () => {
    const f = await createBook();
    const path = `/books/${f.course.id}/chapters/${f.chapterOne.id}/units/${f.unitA.id}`;
    expect((await del(path, admin())).status).toBe(204);
    expect((await del(path, admin())).status).toBe(404);

    const lessons = await db
      .select()
      .from(schema.book_lessons)
      .where(eq(schema.book_lessons.unit_id, f.unitA.id));
    expect(lessons).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Admin — lessons
// ---------------------------------------------------------------------------------------------

describe("lessons", () => {
  const unitPath = (f: Fixture) =>
    `/books/${f.course.id}/chapters/${f.chapterOne.id}/units/${f.unitA.id}`;

  test("POST answers the full lesson model with its defaults", async () => {
    const f = await createBook();
    const res = await post(`${unitPath(f)}/lessons`, {
      ...admin(),
      json: { title: "New Lesson" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(Object.keys(body)).toEqual([
      "id",
      "unit_id",
      "title",
      "difficulty",
      "video_url",
      "text_content",
      "task_json",
      "order_index",
      "is_published",
      "is_completed",
      "is_locked",
    ]);
    expect(body).toMatchObject({
      unit_id: f.unitA.id,
      title: "New Lesson",
      difficulty: "easy",
      video_url: null,
      text_content: null,
      task_json: null,
      order_index: 0,
      is_published: true,
      is_completed: false,
      is_locked: false,
    });
  });

  test("POST takes Pydantic's lax booleans", async () => {
    const f = await createBook();
    const body = await (
      await post(`${unitPath(f)}/lessons`, {
        ...admin(),
        json: { title: "Draft Lesson", is_published: "no" },
      })
    ).json();
    expect(body.is_published).toBe(false);
  });

  test("POST 422 on a boolean it cannot read", async () => {
    const f = await createBook();
    const res = await post(`${unitPath(f)}/lessons`, {
      ...admin(),
      json: { title: "Bad", is_published: "maybe" },
    });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.detail[0]).toMatchObject({
      type: "bool_parsing",
      loc: ["body", "is_published"],
      msg: "Input should be a valid boolean, unable to interpret input",
      input: "maybe",
    });
  });

  test("POST 404 for an unknown unit", async () => {
    const f = await createBook();
    const res = await post(
      `/books/${f.course.id}/chapters/${f.chapterOne.id}/units/99999999/lessons`,
      { ...admin(), json: { title: "Nope" } },
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Unit not found" });
  });

  test("PATCH updates only the keys that are not null", async () => {
    const f = await createBook();
    const res = await patch(`${unitPath(f)}/lessons/${f.easy1.id}`, {
      ...admin(),
      json: {
        title: "Easy One renamed",
        difficulty: null,
        is_published: false,
        task_json: '{"kind":"drag"}',
      },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      id: f.easy1.id,
      title: "Easy One renamed",
      difficulty: "easy",
      text_content: "Body of Easy One",
      task_json: '{"kind":"drag"}',
      is_published: false,
      is_completed: false,
      is_locked: false,
    });
  });

  test("PATCH with only nulls leaves the row alone", async () => {
    const f = await createBook();
    const body = await (
      await patch(`${unitPath(f)}/lessons/${f.easy1.id}`, {
        ...admin(),
        json: { title: null, order_index: null, is_published: null },
      })
    ).json();
    expect(body).toMatchObject({
      title: "Easy One",
      order_index: 0,
      is_published: true,
    });
  });

  test("PATCH 404 when the lesson is in another unit", async () => {
    const f = await createBook();
    const res = await patch(
      `/books/${f.course.id}/chapters/${f.chapterOne.id}/units/${f.unitB.id}/lessons/${f.easy1.id}`,
      { ...admin(), json: { title: "Nope" } },
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Lesson not found" });
  });

  test("DELETE answers 204 and then 404", async () => {
    const f = await createBook();
    const path = `${unitPath(f)}/lessons/${f.easy1.id}`;
    const res = await del(path, admin());
    expect(res.status).toBe(204);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect((await del(path, admin())).status).toBe(404);
  });

  test("403 for a student on every admin lesson route", async () => {
    const f = await createBook();
    expect(
      (
        await post(`${unitPath(f)}/lessons`, {
          ...asStudent(),
          json: { title: "Nope" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await patch(`${unitPath(f)}/lessons/${f.easy1.id}`, {
          ...asStudent(),
          json: { title: "Nope" },
        })
      ).status,
    ).toBe(403);
    expect(
      (await del(`${unitPath(f)}/lessons/${f.easy1.id}`, asStudent())).status,
    ).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------
// Admin — the question pool
// ---------------------------------------------------------------------------------------------

describe("pool", () => {
  const unitPath = (f: Fixture) =>
    `/books/${f.course.id}/chapters/${f.chapterOne.id}/units/${f.unitA.id}`;

  test("bulk adds the ids that are not there yet", async () => {
    const f = await createBook();
    const questions = await createQuestions(3);
    const ids = questions.map((q) => q.id);

    const first = await post(`${unitPath(f)}/pool/bulk`, {
      ...admin(),
      json: { question_ids: ids },
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ added: 3 });

    const second = await post(`${unitPath(f)}/pool/bulk`, {
      ...admin(),
      json: { question_ids: ids },
    });
    expect(await second.json()).toEqual({ added: 0 });

    const rows = await db
      .select()
      .from(schema.book_unit_pool)
      .where(eq(schema.book_unit_pool.unit_id, f.unitA.id));
    expect(rows).toHaveLength(3);
  });

  test("an id repeated inside one request is added once per repeat", async () => {
    const f = await createBook();
    const [q] = await createQuestions(1);
    const res = await post(`${unitPath(f)}/pool/bulk`, {
      ...admin(),
      json: { question_ids: [q!.id, q!.id] },
    });
    // `existing_ids` is never grown inside the loop, so the second copy looks new too.
    expect(await res.json()).toEqual({ added: 2 });
    const rows = await db
      .select()
      .from(schema.book_unit_pool)
      .where(eq(schema.book_unit_pool.unit_id, f.unitA.id));
    expect(rows).toHaveLength(2);
  });

  test("an empty list is accepted", async () => {
    const f = await createBook();
    const res = await post(`${unitPath(f)}/pool/bulk`, {
      ...admin(),
      json: { question_ids: [] },
    });
    expect(await res.json()).toEqual({ added: 0 });
  });

  test("bulk 422 without question_ids", async () => {
    const f = await createBook();
    const res = await post(`${unitPath(f)}/pool/bulk`, {
      ...admin(),
      json: {},
    });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0]).toMatchObject({
      type: "missing",
      loc: ["body", "question_ids"],
    });
  });

  test("bulk 404 for an unknown unit", async () => {
    const f = await createBook();
    const res = await post(
      `/books/${f.course.id}/chapters/${f.chapterOne.id}/units/99999999/pool/bulk`,
      { ...admin(), json: { question_ids: [] } },
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Unit not found" });
  });

  test("bulk 403 for a student", async () => {
    const f = await createBook();
    const res = await post(`${unitPath(f)}/pool/bulk`, {
      ...asStudent(),
      json: { question_ids: [] },
    });
    expect(res.status).toBe(403);
  });

  test("DELETE removes the row, and answers 204 even when there was none", async () => {
    const f = await createBook();
    const [q] = await createQuestions(1);
    await post(`${unitPath(f)}/pool/bulk`, {
      ...admin(),
      json: { question_ids: [q!.id] },
    });

    const res = await del(`${unitPath(f)}/pool/${q!.id}`, admin());
    expect(res.status).toBe(204);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(
      await db
        .select()
        .from(schema.book_unit_pool)
        .where(eq(schema.book_unit_pool.unit_id, f.unitA.id)),
    ).toHaveLength(0);

    // No existence check anywhere: a second delete, and even a nonsense unit, is still a 204.
    expect((await del(`${unitPath(f)}/pool/${q!.id}`, admin())).status).toBe(
      204,
    );
    expect(
      (
        await del(
          `/books/${f.course.id}/chapters/${f.chapterOne.id}/units/99999999/pool/1`,
          admin(),
        )
      ).status,
    ).toBe(204);
  });

  test("DELETE 403 for a student", async () => {
    const f = await createBook();
    expect((await del(`${unitPath(f)}/pool/1`, asStudent())).status).toBe(403);
  });
});
